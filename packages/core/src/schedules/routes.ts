import { cleanupLeftWorkSchema } from '@forge/contracts/cleanup';
import { scheduleRunRecordSchema } from '@forge/contracts/schedules';
import { scriptDoorsSchema } from '@forge/contracts/script-sandbox';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { scheduleKinds } from '../db/schema.js';
import {
  type AuthVars,
  assertEmailVerified,
  requireAuth,
  requireUserOrDevice,
  restActor,
} from '../middleware/auth.js';
import { idParamSchema } from '../middleware/route-errors.js';
import { strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresByRule, requiresNoPermission, requiresOnResolved } from '../permissions/index.js';
import { recordFireLeftWork } from './cleanup-window.js';
import { postRunRecord } from './run-record.js';
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  runScheduleNow,
  updateSchedule,
} from './service.js';

const listQuerySchema = z
  .object({
    projectId: z.uuid(),
    enabled: z.enum(['true', 'false']).optional(),
  })
  .strict();

const apiScheduleKind = z.enum(scheduleKinds);

const scheduleFields = {
  prompt: z.string().trim().min(1).max(20_000).optional(),
  kind: apiScheduleKind.optional(),
  script: z.string().trim().min(1).max(50_000).optional(),
  enabled: z.boolean().optional(),
  targetProjectSlug: z.string().trim().min(1).max(200).nullable().optional(),
  params: z.record(z.string(), z.unknown()).nullable().optional(),
  timeZone: z.string().trim().min(1).max(64).nullable().optional(),
  /** A script schedule's read-only calls on its project's forge-ops target (REQ-87 BC-1); null clears them. */
  ops: scriptDoorsSchema.nullable().optional(),
};

const SELF_NAMED: Record<
  'release_batch' | 'sentry_pull' | 'status_report' | 'daily_review' | 'cleanup' | 'beta_port',
  string
> = {
  beta_port: "it ports forge-beta's issues here and mirrors their status back",
  release_batch: 'it cuts whatever is waiting at the gate',
  daily_review: "it hands the project's master its daily review brief",
  cleanup: "it runs the project's cleanup window",
  sentry_pull: "it pulls whatever the project's Sentry binding declares",
  status_report: 'it sends the project status read to the recipients its params name',
};

export const createSchema = z
  .object({
    projectId: z.uuid(),
    name: z.string().trim().min(1).max(200),
    cron: z.string().trim().min(1).max(200),
    ...scheduleFields,
  })
  .strict()
  .superRefine((data, ctx) => {
    const kind = data.kind ?? 'prompt';
    if (kind === 'script') {
      if (!data.script) {
        ctx.addIssue({
          code: 'custom',
          path: ['script'],
          message: 'script is required when kind is "script"',
        });
      }
      if (data.prompt !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['prompt'],
          message: 'prompt must be omitted when kind is "script"',
        });
      }
    } else if (
      kind === 'release_batch' ||
      kind === 'sentry_pull' ||
      kind === 'status_report' ||
      kind === 'daily_review' ||
      kind === 'cleanup' ||
      kind === 'beta_port'
    ) {
      const what = SELF_NAMED[kind];
      for (const field of ['prompt', 'script'] as const) {
        if ((kind === 'daily_review' || kind === 'cleanup') && field === 'script') continue;
        if (data[field] !== undefined && data[field] !== null) {
          ctx.addIssue({
            code: 'custom',
            path: [field],
            message: `${field} must be omitted when kind is "${kind}" — ${what}`,
          });
        }
      }
    } else if (!data.prompt) {
      ctx.addIssue({
        code: 'custom',
        path: ['prompt'],
        message: 'prompt is required when kind is "prompt"',
      });
    }
  });

const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    cron: z.string().trim().min(1).max(200).optional(),
    ...scheduleFields,
  })
  .strict()
  .refine((o) => Object.keys(o).length > 0, { message: 'no fields to update' })
  .superRefine((data, ctx) => {
    // Only catch the obviously-wrong combination within THIS patch — full
    // consistency against the persisted row (e.g. kind already 'script' on
    // the row, patch only sets `enabled`) is enforced in updateSchedule().
    if (data.kind === 'script' && data.prompt !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['prompt'],
        message: 'prompt must be omitted when kind is "script"',
      });
    }
  });

export const scheduleRoutes = new Hono<{ Variables: AuthVars }>();
scheduleRoutes.use('*', requireAuth(), assertEmailVerified());

const QUERY_PROJECT = 'the project `?projectId=` names';
const CREATES_BY_KIND = requiresByRule(
  'schedules/write-acts.ts:requireScheduleKind',
  "project.admin on the project the body’s `projectId` names, which outside strict the project's master holds for a script schedule",
);
const SCHEDULE_PROJECT = 'the project of the schedule `:id` names';
const FIRE_PROJECT = 'the project of the fire `:fire` names';
const BOX_OF_SESSION = requiresNoPermission(
  "a paired box's device credential admits it, on a session dispatched to that box alone, which `recordFireLeftWork` selects by",
);

scheduleRoutes.get(
  '/',
  zValidator('query', listQuerySchema),
  requiresOnResolved('project.read', QUERY_PROJECT),
  async (c) => {
    const { projectId, enabled } = c.req.valid('query');
    const rows = await listSchedules(
      projectId,
      c.get('userId'),
      enabled === 'true' ? true : enabled === 'false' ? false : undefined,
    );
    return c.json(rows);
  },
);

scheduleRoutes.post('/', CREATES_BY_KIND, zValidator('json', createSchema), async (c) => {
  const input = c.req.valid('json');
  const inserted = await createSchedule(input, c.get('userId'), restActor(c).agency);
  return c.json(inserted, 201);
});

scheduleRoutes.put(
  '/:id',
  zValidator('param', idParamSchema),
  // an owner's own schedule; one owned by another needs project.admin, a per-row rule in the service
  requiresOnResolved('project.write', SCHEDULE_PROJECT),
  zValidator('json', updateSchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const patch = c.req.valid('json');
    const updated = await updateSchedule(id, patch, c.get('userId'), restActor(c).agency);
    return c.json(updated);
  },
);

scheduleRoutes.delete(
  '/:id',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', SCHEDULE_PROJECT),
  async (c) => {
    const { id } = c.req.valid('param');
    await deleteSchedule(id, c.get('userId'));
    return c.body(null, 204);
  },
);

scheduleRoutes.post(
  '/:id/run',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', SCHEDULE_PROJECT),
  async (c) => {
    const { id } = c.req.valid('param');
    const result = await runScheduleNow(id, {
      userId: c.get('userId'),
      viaTokenId: c.get('patTokenId') ?? null,
    });
    return c.json(result, 202);
  },
);

scheduleRoutes.post(
  '/runs/:fire/record',
  zValidator('param', z.object({ fire: z.uuid() }).strict()),
  requiresOnResolved('project.write', FIRE_PROJECT),
  strictBody(
    scheduleRunRecordSchema,
    '{ delta, conclusion, action: { taken, said, evidence? }, next: { what, who, when } } is the record a scheduled agent run ends in (REQ-139); evidence is required where action.taken is true',
  ),
  async (c) =>
    c.json(
      await postRunRecord({
        fireId: c.req.valid('param').fire,
        record: c.req.valid('json'),
        userId: c.get('userId'),
      }),
      201,
    ),
);

/** What a fire's session left in its worktrees, said by the box that ran it once its process ended (ISS-2284 c129). */
scheduleRoutes.post(
  '/sessions/:sessionId/left-work',
  requireUserOrDevice(),
  zValidator('param', z.object({ sessionId: z.uuid() }).strict()),
  BOX_OF_SESSION,
  strictBody(
    cleanupLeftWorkSchema,
    '{ trees: [{ worktree, branch, commit, commitsUnpushed, dirty }], unread } is what a box read of the worktrees a fire session left: trees empty when it left none, unread saying why when the box could not read them',
  ),
  async (c) => {
    const deviceId = c.get('principal') === 'device' ? c.get('deviceId') : undefined;
    if (!deviceId) {
      throw new HTTPException(403, {
        message:
          'only the box that ran a session says what it left: send this with its device credential',
        cause: { code: 'LEFT_WORK_BOX_ONLY' },
      });
    }
    const { sessionId } = c.req.valid('param');
    const recorded = await recordFireLeftWork({ deviceId, sessionId, ...c.req.valid('json') });
    if (!recorded) {
      throw new HTTPException(404, {
        message: `no schedule fire started session ${sessionId} on this box, so nothing keeps what it left`,
        cause: { code: 'LEFT_WORK_NO_FIRE' },
      });
    }
    return c.json(recorded);
  },
);

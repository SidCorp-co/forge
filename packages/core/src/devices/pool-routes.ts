/**
 * The device-facing half of master orchestration: read the pool, take work,
 * give it back, and read load.
 *
 * Every route here is the device's own principal — the master reaches core
 * only through its daemon, so there is one holder of the device token.
 */

import { REASON_LINE_MAX } from '@forge/contracts/comments';
import { masterLimitRecordSchema } from '@forge/contracts/master-verdict';
import { plainDecisionSchema } from '@forge/contracts/plain-decision';
import {
  QUESTION_ABOUT_SHAPE_SENTENCE,
  questionAboutRequestSchema,
} from '@forge/contracts/questions';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { runnerLimitReasons } from '../db/schema.js';
import {
  answerShapes,
  optionAuthorities,
  optionBindings,
  optionExecutors,
  questionBlockerKinds,
} from '../db/schema-questions.js';
import { utf16String } from '../lib/utf16-string.js';
import { type DeviceVars, requireDevice } from '../middleware/require-device.js';
import { fieldShape, noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresNoPermission } from '../permissions/index.js';
import { assertDeviceBoundToProject } from './device-project.js';
import { refuseDevice } from './refusals.js';
import { notFound, sessionParamsSchema } from './route-errors.js';

const ASK_REQUIRED = 'id, projectId and prompt are required';
const askRequired = z.string({ error: ASK_REQUIRED }).min(1, { error: ASK_REQUIRED });

const askBodySchema = z.object({
  id: askRequired,
  projectId: askRequired,
  issueId: z.string().optional(),
  agentSessionId: z.string().optional(),
  runId: z.string().optional(),
  prompt: askRequired,
  blockerKind: z.enum(questionBlockerKinds).optional(),
  /** The run judged it serious (REQ-79 BC-13): a run asks a person only for such a decision, on a strict project. */
  serious: z.boolean().optional(),
  /** The project rule naming the person's act the run asks for (ISS-869): it admits the ask on any profile. */
  rule: z.string().trim().min(1).max(200).optional(),
  answerShape: z.enum(answerShapes).optional(),
  options: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        authority: z.enum(optionAuthorities),
        bindsTo: z.enum(optionBindings),
        executedBy: z.enum(optionExecutors),
        fingerprint: z.string().optional(),
      }),
    )
    .optional(),
  recommendedOptionId: z.string().optional(),
  needed: z.string().optional(),
  /** A free-text round's recommended answer: a run asking a person owes one (REQ-41 BC-2). */
  recommended: z.string().max(2000).optional(),
  assumed: z.record(z.string(), z.unknown()).optional(),
  cost: z
    .object({
      claimsHeld: z.number().optional(),
      workspacesPinned: z.number().optional(),
      dependents: z.number().optional(),
    })
    .optional(),
  sensitive: z.boolean().optional(),
  about: questionAboutRequestSchema.optional(),
  plain: plainDecisionSchema.optional(),
  /**
   * The Claude Code permission prompt this asks a person to allow or deny, as the box's relay hook
   * read it (ISS-1268 B3): the resident session's name, the tool, and Claude Code's prompt id.
   */
  permissionPrompt: z
    .strictObject({
      session: z.string().trim().min(1).max(200),
      tool: z.string().trim().min(1).max(200),
      promptId: z.string().max(200).nullish(),
    })
    .optional(),
});

type AskBody = z.infer<typeof askBodySchema>;

const answerQuerySchema = z.object({ runId: z.string().optional() });

/** A dialog the box read on a resident session and answered itself (ISS-1268 C2). */
const sessionPromptSchema = z
  .strictObject({
    projectId: z.string().min(1).nullish(),
    session: z.string().trim().min(1).max(200),
    text: z.string().min(1).max(4000),
    needs: z.string().max(1000).nullish(),
    by: z.enum(['catalog', 'safe', 'unread', 'stuck', 'parked']),
    answer: z.string().trim().min(1).max(200),
  })
  .refine((b) => b.by === 'parked' || Boolean(b.projectId), {
    path: ['projectId'],
    message:
      'projectId is required unless by is `parked`, an interactive pane told its box owner alone',
  });

/** The box ending a relayed permission prompt it denied at its own bound (ISS-1268 B3). */
const expireBodySchema = z.strictObject({
  runId: z.string().min(1),
  projectId: z.string().min(1),
  waitedSeconds: z
    .number()
    .int()
    .min(0)
    .max(24 * 60 * 60),
});

import { type ResolvedLeaseKey, readDeviceIssueLease, resolveLeaseKey } from '../issues/index.js';
import { releaseHoldsOf, releaseJobHold } from '../jobs/index.js';
import { RefusalError } from '../lib/refusal.js';
import { assertMasterSessionHeld, prepareJobForMaster, startJobForMaster } from './claim.js';
import { clearMasterLimit, judgeMasterLimit, recordMasterLimit } from './master-limit.js';
import { closeMasterSession } from './master-session.js';
import { readPool } from './pool.js';
import { devicesPorts } from './ports.js';
import { readRunSessionTerminal, releaseIssueLease } from './run-session.js';
import { deviceRunSessionRoutes } from './run-session-routes.js';

const DEVICE_OWN = requiresNoPermission(
  'a paired box’s device credential admits it; each read and write is selected by that device, which the service holds to the projects, sessions and requests it serves',
);

export const devicePoolRoutes = new Hono<{ Variables: DeviceVars }>();

// The device's run-session and inbox routes live in their own files and mount here.
devicePoolRoutes.route('/', deviceRunSessionRoutes);

const poolQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  projectId: z.string().uuid().optional(),
});

devicePoolRoutes.get(
  '/me/pool',
  requireDevice(),
  DEVICE_OWN,
  zValidator('query', poolQuerySchema),
  async (c) => {
    const { limit, projectId } = c.req.valid('query');
    const deviceId = c.get('device').id;
    const items = await readPool({ deviceId, projectId, limit });
    return c.json({ items, count: items.length });
  },
);

const leaseParamsSchema = z.object({ issueKey: z.string().min(1).max(64) });
/** `sessionId` names the run session asking, so a give-back reaches only that run's lease (ISS-752). */
const leaseQuerySchema = z.object({
  projectId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
});

/**
 * The lease this request is about, or the refusal that says why there is none.
 *
 * Both endpoints go through it, because the pool hands a box the project's own
 * prefixed key while the store keeps the canonical one, and an endpoint that
 * skips the mapping answers about a lease that does not exist (ISS-1139).
 */
async function leaseKeyOf(rawKey: string, projectId?: string): Promise<ResolvedLeaseKey> {
  const resolved = await resolveLeaseKey({ rawKey, projectId: projectId ?? null });
  if (resolved.ok) return resolved.key;
  const { code, message } = resolved.refusal;
  throw new RefusalError([{ code, path: '/issueKey', detail: message }], code);
}

devicePoolRoutes.get(
  '/me/run-sessions/:sessionId',
  requireDevice(),
  DEVICE_OWN,
  zValidator('param', sessionParamsSchema),
  noQuery,
  async (c) => {
    const { sessionId } = c.req.valid('param');
    const terminal = await readRunSessionTerminal({ deviceId: c.get('device').id, sessionId });
    if (terminal === null) throw notFound('run session');
    return c.json({ sessionTerminal: terminal });
  },
);

devicePoolRoutes.get(
  '/me/issue-leases/:issueKey',
  requireDevice(),
  DEVICE_OWN,
  zValidator('param', leaseParamsSchema),
  zValidator('query', leaseQuerySchema),
  async (c) => {
    const query = c.req.valid('query');
    const key = await leaseKeyOf(c.req.valid('param').issueKey, query.projectId);
    // Three questions, each answered, because they are different ones: `held` is
    // the fleet-wide fact, `heldByThisDevice` this box's, and `heldByThisSession`
    // what a close loop asking "has my run given this back" means. Answering the
    // second under the first name is the defect ISS-1109 closed; the third under
    // the second, ISS-752.
    return c.json(
      await readDeviceIssueLease({
        deviceId: c.get('device').id,
        issueKey: key.issueKey,
        projectId: key.projectId,
        sessionId: query.sessionId ?? null,
      }),
    );
  },
);

devicePoolRoutes.delete(
  '/me/issue-leases/:issueKey',
  requireDevice(),
  DEVICE_OWN,
  zValidator('param', leaseParamsSchema),
  zValidator('query', leaseQuerySchema),
  async (c) => {
    const rawKey = c.req.valid('param').issueKey;
    const query = c.req.valid('query');
    const key = await leaseKeyOf(rawKey, query.projectId);
    const outcome = await releaseIssueLease({
      deviceId: c.get('device').id,
      issueKey: key.issueKey,
      projectId: key.projectId,
      sessionId: query.sessionId ?? null,
    });
    if (outcome.released) {
      return c.json({ ok: true, issueKey: key.issueKey, projectId: outcome.projectId });
    }
    // A delete that matched nothing is not a success: the box reads the ack as
    // the issue handed back and stops watching it (ISS-1139).
    // Which of this box's runs is giving back is unsaid, and the lease is a live run's: taking it
    // is how an older run's close took a newer run's issue (ISS-752).
    if (outcome.reason === 'run_unnamed') {
      throw refuseDevice(
        'ISSUE_LEASE_RUN_UNNAMED',
        [
          `${key.issueKey} is held on this box by live run session ${outcome.holder.sessionId} (run ${outcome.holder.runId}), and this give-back names no run session, so nothing was given back.`,
          'A give-back names the run session returning its lease: send `?sessionId=<id>`. A lease whose run session has ended is given back without one.',
        ].join('\n'),
      );
    }
    if (outcome.reason === 'ambiguous') {
      throw refuseDevice(
        'ISSUE_LEASE_AMBIGUOUS',
        [
          `this box holds ${outcome.projectIds.length} leases on ${key.issueKey}, one per project, and nothing was given back.`,
          ...outcome.projectIds.map((id) => `  ${key.issueKey} in project ${id}`),
          "A lease is given back for the project it was taken for, so name one: send `?projectId=<id>`, or that project's own issue prefix in the key.",
        ].join('\n'),
      );
    }
    throw new HTTPException(404, {
      message: `no lease on ${key.issueKey}${key.projectId ? ` in project ${key.projectId}` : ''} is held by this box, so nothing was given back. \`${rawKey}\` resolved to the canonical \`${key.issueKey}\`, which is the form the lease store keeps.`,
      cause: { code: 'ISSUE_LEASE_NOT_HELD', details: { issueKey: key.issueKey } },
    });
  },
);

const claimBodySchema = z.object({
  jobId: z.string().uuid(),
  sessionId: z.string().uuid(),
});

/**
 * Take a job without starting it (ISS-919 B2).
 *
 * The job comes back `queued` and held, with its token and preparation. The
 * caller owes `/me/pool/start` or a release. Nothing taken is a refusal under a
 * `POOL_*` code with its declared status (`@forge/contracts/devices`).
 */
devicePoolRoutes.post(
  '/me/pool/prepare',
  requireDevice(),
  DEVICE_OWN,
  zValidator('json', claimBodySchema),
  async (c) => {
    const { jobId, sessionId } = c.req.valid('json');
    const result = await prepareJobForMaster({ jobId, deviceId: c.get('device').id, sessionId });
    return c.json(result);
  },
);

/** Hand a prepared job to the process now starting it. */
devicePoolRoutes.post(
  '/me/pool/start',
  requireDevice(),
  DEVICE_OWN,
  zValidator('json', claimBodySchema),
  async (c) => {
    const { jobId, sessionId } = c.req.valid('json');
    const result = await startJobForMaster({ jobId, deviceId: c.get('device').id, sessionId });
    return c.json(result);
  },
);

const releaseBodySchema = z.object({
  jobId: z.string().uuid().optional(),
  sessionId: z.string().uuid(),
});

devicePoolRoutes.post(
  '/me/pool/release',
  requireDevice(),
  DEVICE_OWN,
  zValidator('json', releaseBodySchema),
  async (c) => {
    const { jobId, sessionId } = c.req.valid('json');
    // A master that died still owns the holds it left, so its box may give them back.
    await assertMasterSessionHeld({ deviceId: c.get('device').id, sessionId, live: false });
    if (jobId) {
      const released = await releaseJobHold(jobId, sessionId);
      return c.json({ released: released ? 1 : 0 });
    }
    const released = await releaseHoldsOf(sessionId);
    return c.json({ released });
  },
);
const masterCloseBodySchema = z.object({
  sessionId: z.string().uuid(),
  reason: z.string().min(1).max(REASON_LINE_MAX),
});

/** The runner reporting a master it watched die (ISS-919 B3). */
devicePoolRoutes.post(
  '/me/master-session/close',
  requireDevice(),
  DEVICE_OWN,
  zValidator('json', masterCloseBodySchema),
  async (c) => {
    const { sessionId, reason } = c.req.valid('json');
    // An id that was never a master on this box is refused; one already ended answers closed: false.
    await assertMasterSessionHeld({ deviceId: c.get('device').id, sessionId, live: false });
    const closed = await closeMasterSession({ deviceId: c.get('device').id, sessionId, reason });
    return c.json({ closed });
  },
);

function askAnswerOf(body: AskBody) {
  if (body.answerShape === 'free_text') {
    return {
      shape: 'free_text' as const,
      needed: body.needed ?? '',
      ...(body.recommended === undefined ? {} : { recommended: body.recommended }),
    };
  }
  return {
    shape: 'choice' as const,
    options: (body.options ?? []).map(({ fingerprint, ...o }) =>
      fingerprint === undefined ? o : { ...o, fingerprint },
    ),
    recommendedOptionId: body.recommendedOptionId ?? '',
  };
}

devicePoolRoutes.post(
  '/me/questions',
  requireDevice(),
  DEVICE_OWN,
  zValidator(
    'json',
    askBodySchema,
    fieldShape('about', 'QUESTION_ABOUT_SHAPE', QUESTION_ABOUT_SHAPE_SENTENCE),
  ),
  async (c) => {
    const { permissionPrompt, ...body } = c.req.valid('json');
    await assertDeviceBoundToProject(c.get('device').id, body.projectId);
    if (permissionPrompt && body.issueId) {
      throw new HTTPException(400, {
        message:
          'a relayed permission prompt is asked on no issue: it stands on the session that raised it (`permissionPrompt.session`), so drop `issueId`',
        cause: { code: 'QUESTION_SHAPE_INVALID' },
      });
    }
    const q = await devicesPorts().questions.askQuestion({
      ...body,
      ...(permissionPrompt
        ? {
            origin: {
              kind: 'permission_prompt',
              session: permissionPrompt.session,
              tool: permissionPrompt.tool,
              promptId: permissionPrompt.promptId ?? null,
            },
          }
        : {}),
      id: body.id,
      projectId: body.projectId,
      prompt: body.prompt,
      blockerKind: body.blockerKind ?? 'human',
      answer: askAnswerOf(body),
      askedByRun: true,
    });
    if (body.runId) {
      await devicesPorts().questions.registerWaiter({
        questionId: q.id,
        deviceId: c.get('device').id,
        runId: body.runId,
      });
    }
    return c.json({ questionId: q.id });
  },
);

devicePoolRoutes.get(
  '/me/questions/:questionId',
  requireDevice(),
  DEVICE_OWN,
  zValidator('query', answerQuerySchema),
  async (c) => {
    const questionId = c.req.param('questionId');
    const waiter = await devicesPorts().questions.waiterFor({
      questionId,
      deviceId: c.get('device').id,
      runId: c.req.valid('query').runId ?? '',
    });
    if (!waiter) throw notFound('question');
    return c.json({ answer: await devicesPorts().questions.answerOf(questionId) });
  },
);

/**
 * The box's watcher read a dialog standing on a resident session that its relay never answered and
 * answered it within one cycle, from its dialog catalog or with Escape; the project's admins are told
 * with the session, the text it read and what the session needs (ISS-1268 C2). An interactive pane
 * standing at an account or login dialog, no key pressed, is told its box's owner (ISS-2284).
 */
devicePoolRoutes.post(
  '/me/session-prompts',
  requireDevice(),
  DEVICE_OWN,
  zValidator('json', sessionPromptSchema),
  async (c) => {
    const body = c.req.valid('json');
    const device = c.get('device');
    const projectId = body.projectId ?? null;
    if (projectId) await assertDeviceBoundToProject(device.id, projectId);
    const told = await devicesPorts().questions.raiseSessionPrompt({
      ...body,
      projectId,
      ownerId: device.ownerId,
      needs: body.needs ?? null,
    });
    return c.json({ told });
  },
);

/**
 * The box's relay hook denied a permission prompt nobody answered within its bound, and ends the
 * question it asked so no later answer reads as acted on; core tells the project's admins (ISS-1268 B3).
 */
devicePoolRoutes.post(
  '/me/questions/:questionId/expire',
  requireDevice(),
  DEVICE_OWN,
  zValidator('json', expireBodySchema),
  async (c) => {
    const questionId = c.req.param('questionId');
    const body = c.req.valid('json');
    const deviceId = c.get('device').id;
    const waiter = await devicesPorts().questions.waiterFor({
      questionId,
      deviceId,
      runId: body.runId,
    });
    if (!waiter) throw notFound('question');
    const ended = await devicesPorts().questions.expirePermissionPrompt({
      questionId,
      projectId: body.projectId,
      deviceId,
      waitedSeconds: body.waitedSeconds,
    });
    return c.json(ended);
  },
);

const masterLimitSchema = z.object({
  reason: z.enum(runnerLimitReasons),
  resetsInSeconds: z
    .number()
    .int()
    .min(0)
    .max(7 * 24 * 60 * 60)
    .nullish(),
  detail: utf16String(200).min(1),
});

devicePoolRoutes.post(
  '/me/limit',
  requireDevice(),
  DEVICE_OWN,
  zValidator('json', masterLimitSchema),
  async (c) => {
    const body = c.req.valid('json');
    const resetsInSeconds = body.resetsInSeconds ?? null;
    if (body.reason === 'auth' && resetsInSeconds !== null) {
      throw new HTTPException(400, {
        message: "an 'auth' limit has no reset — report it without `resetsInSeconds`",
        cause: { code: 'AUTH_LIMIT_HAS_NO_RESET' },
      });
    }
    const stamped = await recordMasterLimit(c.get('device').id, {
      reason: body.reason,
      refusedAt: new Date(),
      resetsInSeconds,
      detail: body.detail,
    });
    if (!stamped) throw notFound('claude-code runner for this device');
    return c.json({ runnerId: stamped.runnerId });
  },
);

devicePoolRoutes.post(
  '/me/limit/record',
  requireDevice(),
  DEVICE_OWN,
  zValidator('json', z.strictObject({ record: masterLimitRecordSchema })),
  async (c) => {
    const judged = await judgeMasterLimit(c.get('device').id, c.req.valid('json').record);
    if (!judged) throw notFound('claude-code runner for this device');
    return c.json(judged);
  },
);

devicePoolRoutes.delete('/me/limit', requireDevice(), DEVICE_OWN, async (c) => {
  const cleared = await clearMasterLimit(c.get('device').id);
  if (!cleared) throw notFound('claude-code runner for this device');
  return c.json({ runnerId: cleared.runnerId });
});

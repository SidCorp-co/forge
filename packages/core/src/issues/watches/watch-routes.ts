/**
 * An issue's watches over REST (ISS-1638, REQ-122 BC-13): a live criterion becomes a watch stored on the
 * issue instead of a hold on its close. `POST /api/issues/:id/watches` stores one, `GET` lists them with
 * the outcome and the rows each cites; the run holding the issue withdraws one (`DELETE
 * .../watches/:watchId`) or edits an open one (`PATCH`), each refused by name to anyone else.
 */

import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { WATCH_SOURCES } from '../../db/schema-issue-watches.js';
import { RefusalError, refused } from '../../lib/refusal.js';
import {
  type AuthVars,
  assertEmailVerified,
  requireAuth,
  restActor,
} from '../../middleware/auth.js';
import { idParamSchema } from '../../middleware/route-errors.js';
import { noQuery, strictBody, zValidator } from '../../middleware/zod-validator.js';
import { requiresOnResolved } from '../../permissions/index.js';
import { callerBoxOf } from '../caller-box.js';
import { heldIssue, ISSUE_PROJECT } from '../issue-route-ref.js';
import { editWatch, type WatchWriter, withdrawWatch } from './watch-edit.js';
import { addWatch, watchesOf } from './watch-store.js';

const WATCH_SHAPE =
  '{ "source": "support_actions"|"room_turns"|"agent_session_events"|"workflow_runs", "expectedPattern": "<regex>", "badPattern": "<regex>", "deadline": "<ISO time>", "criterion"?: <n>, "scope"?: {"kind": "<support action kind>"} | {"workflow": "<workflow code>", "shop"?: "<store>", "binding"?: "<binding id>"}, "since"?: "<ISO time>" }';

const watchSchema = z.strictObject({
  source: z.string().min(1).max(64),
  criterion: z.number().int().positive().optional(),
  scope: z
    .strictObject({
      kind: z.string().max(200).optional(),
      workflow: z.string().min(1).max(200).optional(),
      shop: z.string().min(1).max(200).optional(),
      binding: z.string().min(1).max(200).optional(),
    })
    .optional(),
  expectedPattern: z.string().min(1).max(1000),
  badPattern: z.string().min(1).max(1000),
  since: z.coerce.date().optional(),
  deadline: z.coerce.date(),
});

const WATCH_EDIT_SHAPE =
  '{ "expectedPattern"?: "<regex>", "badPattern"?: "<regex>", "deadline"?: "<ISO time>", "scope"?: {"kind": "<support action kind>"} }';

const watchEditSchema = z.strictObject({
  scope: z.strictObject({ kind: z.string().max(200).optional() }).optional(),
  expectedPattern: watchSchema.shape.expectedPattern.optional(),
  badPattern: watchSchema.shape.badPattern.optional(),
  deadline: watchSchema.shape.deadline.optional(),
});

const watchParamSchema = idParamSchema.extend({ watchId: z.uuid() });

export const issueWatchRoutes = new Hono<{ Variables: AuthVars }>();
issueWatchRoutes.use('/:id/watches', requireAuth(), assertEmailVerified());
issueWatchRoutes.use('/:id/watches/:watchId', requireAuth(), assertEmailVerified());

async function writerOf(c: Context<{ Variables: AuthVars }>): Promise<WatchWriter> {
  const actor = restActor(c);
  return {
    actor: { type: 'user', id: actor.id, agency: actor.agency },
    box: await callerBoxOf(actor.id, c.get('patDeviceId') ?? null),
  };
}

/** GET /api/issues/:id/watches */
issueWatchRoutes.get(
  '/:id/watches',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.read', ISSUE_PROJECT),
  noQuery,
  async (c) => {
    const issue = await heldIssue(c.req.valid('param').id, c.get('userId'), 'project.read');
    return c.json({ sources: WATCH_SOURCES, watches: await watchesOf(issue.id) });
  },
);

/** POST /api/issues/:id/watches */
issueWatchRoutes.post(
  '/:id/watches',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  strictBody(watchSchema, WATCH_SHAPE),
  async (c) => {
    const issue = await heldIssue(c.req.valid('param').id, c.get('userId'), 'project.write');
    const body = c.req.valid('json');
    try {
      const row = await addWatch({
        issueId: issue.id,
        source: body.source,
        expectedPattern: body.expectedPattern,
        badPattern: body.badPattern,
        deadline: body.deadline,
        createdBy: restActor(c).id,
        ...(body.criterion !== undefined ? { criterion: body.criterion } : {}),
        ...(body.scope ? { scope: body.scope } : {}),
        ...(body.since ? { since: body.since } : {}),
      });
      return c.json(row, 201);
    } catch (err) {
      if (err instanceof RefusalError) return refused(c, err.refusals, 'WATCH_REFUSED');
      throw err;
    }
  },
);

/** DELETE /api/issues/:id/watches/:watchId — the holder withdraws a watch; its history stays. */
issueWatchRoutes.delete(
  '/:id/watches/:watchId',
  zValidator('param', watchParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  noQuery,
  async (c) => {
    const { id, watchId } = c.req.valid('param');
    const issue = await heldIssue(id, c.get('userId'), 'project.write');
    try {
      return c.json(await withdrawWatch(issue.id, watchId, await writerOf(c)));
    } catch (err) {
      if (err instanceof RefusalError) return refused(c, err.refusals, 'WATCH_REFUSED');
      throw err;
    }
  },
);

/** PATCH /api/issues/:id/watches/:watchId — the holder edits an open watch. */
issueWatchRoutes.patch(
  '/:id/watches/:watchId',
  zValidator('param', watchParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  strictBody(watchEditSchema, WATCH_EDIT_SHAPE),
  async (c) => {
    const { id, watchId } = c.req.valid('param');
    const issue = await heldIssue(id, c.get('userId'), 'project.write');
    try {
      return c.json(await editWatch(issue.id, watchId, c.req.valid('json'), await writerOf(c)));
    } catch (err) {
      if (err instanceof RefusalError) return refused(c, err.refusals, 'WATCH_REFUSED');
      throw err;
    }
  },
);

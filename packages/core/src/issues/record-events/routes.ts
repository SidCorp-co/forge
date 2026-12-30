// `POST /api/issues/:id/events` writes a typed record; `GET` reads an issue's records (ISS-56);
// `POST /api/issues/:id/events/:eventId/withdraw` withdraws a decision, which then stops being read
// as standing (ISS-585); `…/settle` ends a decision's hold by a recorded act (ISS-1538).

import {
  isRecordEventKind,
  RECORD_DIGEST_KIND,
  RECORD_EVENT_KINDS,
  RECORD_WITHDRAWN_READS,
  type RecordEventRefusalCode,
  SETTLE_DECISION_SHAPE,
  settleDecisionRequestSchema,
  WITHDRAW_RECORD_SHAPE,
  withdrawRecordRequestSchema,
} from '@forge/contracts/record-events';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { refuser } from '../../lib/refusal.js';
import {
  type AuthVars,
  assertEmailVerified,
  requireAuth,
  restActor,
} from '../../middleware/auth.js';
import { idParamSchema } from '../../middleware/route-errors.js';
import { invalid, strictBody, zValidator } from '../../middleware/zod-validator.js';
import { requiresByRule, requiresOnResolved } from '../../permissions/index.js';
import type { Actor } from '../activity.js';
import { issueDisplayIds } from '../display-ids.js';
import { heldIssue, ISSUE_PROJECT } from '../issue-route-ref.js';
import { decisionUntilWarnings } from './decision-until.js';
import { holdWaiterWarnings } from './decision-waiter.js';
import { settleDecision } from './settle.js';
import { listRecordEvents, type RecordEvent } from './store.js';
import { withdrawRecordEvent } from './withdraw.js';
import { writeScreenedRecordEvent } from './write.js';

/** Shape only: the kind, contract and fields are judged by `assertRecordEventDraft`, by name. */
const eventBodySchema = z
  .object({
    kind: z.string().max(64),
    contract: z.number(),
    fields: z.array(z.object({ key: z.string().max(64), value: z.string() }).strict()),
  })
  .strict();

const listQuerySchema = z
  .object({
    kind: z.string().max(64).optional(),
    limit: z.coerce.number().int().min(1).max(1000).optional(),
    withdrawn: z.enum(RECORD_WITHDRAWN_READS).optional(),
  })
  .strict();

const withdrawParamSchema = z.object({ id: z.uuid(), eventId: z.uuid() });

/** The wire shape of one event: what `@forge/contracts` `RecordEventView` declares. */
function serializeRecordEvent(event: RecordEvent) {
  const { withdrawn, ...rest } = event;
  return {
    ...rest,
    createdAt: event.createdAt.toISOString(),
    ...(withdrawn ? { withdrawn: { ...withdrawn, at: withdrawn.at.toISOString() } } : {}),
  };
}

function actorOf(c: Context<{ Variables: AuthVars }>): Actor {
  const deviceId = c.get('patDeviceId') ?? null;
  return deviceId ? { type: 'device', id: deviceId, agency: 'agent' } : restActor(c);
}

const refuseEvent = refuser<RecordEventRefusalCode>('EVENT_REFUSED');

export const recordEventRoutes = new Hono<{ Variables: AuthVars }>();
recordEventRoutes.use('/:id/events', requireAuth(), assertEmailVerified());

recordEventRoutes.post(
  '/:id/events',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  zValidator('json', eventBodySchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const draft = c.req.valid('json');
    const issue = await heldIssue(id, c.get('userId'), 'project.write');
    const event = await writeScreenedRecordEvent({
      projectId: issue.projectId,
      issueId: issue.id,
      actor: actorOf(c),
      ...draft,
    });
    const written = serializeRecordEvent(event);
    const warnings = [
      ...decisionUntilWarnings(event.kind, event.fields, event.createdAt, issue.status),
      ...(await holdWaiterWarnings(
        issue.projectId,
        event.kind,
        event.fields,
        event.createdAt,
        issue.status,
      )),
    ];
    return c.json(warnings.length > 0 ? { ...written, warnings } : written, 201);
  },
);

recordEventRoutes.get(
  '/:id/events',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.read', ISSUE_PROJECT),
  zValidator('query', listQuerySchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { kind, limit, withdrawn } = c.req.valid('query');
    if (kind !== undefined && kind !== RECORD_DIGEST_KIND && !isRecordEventKind(kind)) {
      throw refuseEvent(
        'EVENT_KIND_UNKNOWN',
        `\`${kind}\` is not a record kind — filter by one of: ${[...RECORD_EVENT_KINDS, RECORD_DIGEST_KIND].join(', ')}`,
        '/kind',
      );
    }
    const issue = await heldIssue(id, c.get('userId'), 'project.read');
    const events = await listRecordEvents(issue.id, {
      ...(kind ? { kinds: [kind as RecordEvent['kind']] } : {}),
      ...(limit ? { limit } : {}),
      ...(withdrawn ? { withdrawn } : {}),
    });
    return c.json({ items: events.map(serializeRecordEvent) });
  },
);

recordEventRoutes.use('/:id/events/:eventId/withdraw', requireAuth(), assertEmailVerified());

recordEventRoutes.post(
  '/:id/events/:eventId/withdraw',
  zValidator(
    'param',
    withdrawParamSchema,
    invalid('invalid path: /api/issues/<issue uuid>/events/<record uuid>/withdraw'),
  ),
  requiresByRule(
    'issues/record-events/withdraw.ts:withdrawRecordEvent',
    "project.write on the issue's project, then the decision's own writer or a holder of project.admin",
  ),
  strictBody(withdrawRecordRequestSchema, WITHDRAW_RECORD_SHAPE),
  async (c) => {
    const { id, eventId } = c.req.valid('param');
    const { reason } = c.req.valid('json');
    const userId = c.get('userId');
    const issue = await heldIssue(id, userId, 'project.write', 'withdrawing a decision');
    const issueKey = (await issueDisplayIds([issue.id])).get(issue.id) ?? issue.id;
    const withdrawal = await withdrawRecordEvent({
      projectId: issue.projectId,
      issueId: issue.id,
      issueKey,
      eventId,
      reason,
      actor: actorOf(c),
      userId,
    });
    return c.json(serializeRecordEvent(withdrawal), 201);
  },
);

recordEventRoutes.use('/:id/events/:eventId/settle', requireAuth(), assertEmailVerified());

recordEventRoutes.post(
  '/:id/events/:eventId/settle',
  zValidator(
    'param',
    withdrawParamSchema,
    invalid('invalid path: /api/issues/<issue uuid>/events/<decision record uuid>/settle'),
  ),
  requiresByRule(
    'issues/record-events/settle.ts:settleDecision',
    "project.write on the issue's project, then the decision's author, a holder of project.admin, or a judge with a verdict on the issue",
  ),
  strictBody(settleDecisionRequestSchema, SETTLE_DECISION_SHAPE),
  async (c) => {
    const { id, eventId } = c.req.valid('param');
    const userId = c.get('userId');
    const issue = await heldIssue(id, userId, 'project.write', 'settling a decision');
    const issueKey = (await issueDisplayIds([issue.id])).get(issue.id) ?? issue.id;
    const settled = await settleDecision({
      projectId: issue.projectId,
      issueId: issue.id,
      issueKey,
      eventId,
      request: c.req.valid('json'),
      actor: actorOf(c),
      userId,
    });
    return c.json(serializeRecordEvent(settled), 201);
  },
);

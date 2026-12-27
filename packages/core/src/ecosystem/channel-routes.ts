import { channelHandoffRequestSchema } from '@forge/contracts/channel-handoff';
import { REASON_LINE_MAX } from '@forge/contracts/comments';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, noQuery, refuseFieldShape, zValidator } from '../middleware/zod-validator.js';
import { requiresByRule } from '../permissions/index.js';
import { uuid } from '../project-config/index.js';
import { openGateQuestionsOf } from '../questions/index.js';
import { forbidden, refusedBy } from './access.js';
import type { ChannelOutcome } from './channel-act.js';
import { type ChannelNeed, channelRoleRefusal, writerOf } from './channel-author.js';
import { supersede, withdraw } from './channel-ends.js';
import { handOff } from './channel-handoff.js';
import { holdOrRelease } from './channel-holds.js';
import { readChannelMembers } from './channel-members.js';
import { inbox, outbox, readAs, standingOf, threadAs, unanswered } from './channel-read.js';
import { NUMBER_PATTERN } from './channel-schema.js';
import { createDraft, editDraft, submit } from './channel-service.js';
import {
  holdView,
  inboxView,
  outboxView,
  threadView,
  unansweredView,
  viewOf,
} from './channel-view.js';
import type { ChannelRefusalCode } from './refusals.js';

export const channelProjectRoutes = new Hono<{ Variables: AuthVars }>();

channelProjectRoutes.use('/:id/channel/*', requireAuth(), assertEmailVerified());

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);

const docParam = zValidator(
  'param',
  z.object({ id: z.uuid(), doc: z.uuid() }),
  invalid('invalid path: the project and the document are uuids'),
);

const refParam = zValidator(
  'param',
  z.object({ id: z.uuid(), ref: z.union([z.uuid(), z.string().regex(NUMBER_PATTERN)]) }),
  invalid('invalid path: a document is named by its uuid or its number'),
);

const threadParam = zValidator(
  'param',
  z.object({ id: z.uuid(), number: z.string().regex(NUMBER_PATTERN) }),
  invalid('invalid path: a conversation is named by its number'),
);

const draftFields = {
  type: z.unknown(),
  to: z.unknown(),
  subject: z.unknown(),
  dueBy: z.unknown().optional(),
  inReplyTo: z.unknown().optional(),
  body: z.unknown(),
};

const DRAFT_SHAPE =
  "{ type, to: [each a member project's slug or uuid], subject, dueBy?, inReplyTo?, body }; core sets id, from, number, state, gate and the author";

const draftBody = zValidator(
  'json',
  z.strictObject({ ecosystem: uuid(), ...draftFields }),
  invalid(`a draft is { ecosystem: <uuid>, ...${DRAFT_SHAPE} }`),
);

const editBody = zValidator(
  'json',
  z.strictObject(draftFields),
  invalid(`an edit is ${DRAFT_SHAPE}`),
);

const reasonBody = (code: ChannelRefusalCode, act: string) =>
  zValidator(
    'json',
    z.strictObject({ reason: z.string().trim().min(1).max(REASON_LINE_MAX) }),
    invalid(
      `${act} says why: the body is { "reason": 1 to 500 characters }, and both sides read it.`,
      code,
    ),
  );

const supersedeBody = zValidator(
  'json',
  z.strictObject({
    by: z.string().regex(NUMBER_PATTERN),
    reason: z.string().trim().min(1).max(REASON_LINE_MAX),
  }),
  invalid(
    'a supersession names its replacement and says why: the body is { "by": <the number of the published replacement>, "reason": 1 to 500 characters }.',
    'SUPERSEDE_WITHOUT_REASON',
  ),
);

const holdBody = zValidator(
  'json',
  z.strictObject({ reason: z.string().optional() }),
  invalid('a hold is { reason }, and a release is { reason? }'),
);

function answer(c: Context, outcome: ChannelOutcome) {
  if (!outcome.ok) return refused(c, outcome.refusals, 'ECOSYSTEM_REFUSED');
  return c.json(viewOf(outcome.served));
}

// who may act is decided by the channel's role rule, which both doors share, with no floor: a
// project.read floor would answer before the rule's own refusal (CHANNEL_NO_ROLE's detail), and the
// hold rule decides a hold and a release (HOLD_NOT_AUTHORISED) once the read is held
const ROLE_RULE = 'ecosystem/channel-author.ts:channelRoleRefusal';
const READS = requiresByRule(
  ROLE_RULE,
  'any role on the project the path names reads its channel; no role is refused by the role rule',
);
const WRITES = requiresByRule(
  ROLE_RULE,
  'member or above on the project the path names writes its channel; no role is refused by the role rule',
);
const HOLDS = requiresByRule(
  'ecosystem/channel-hold-rules.ts:holdRefusals',
  'any role reads, then a person with a member role on a side party to the conversation holds or releases it (HOLD_NOT_AUTHORISED)',
);

async function mayAct(c: Context<{ Variables: AuthVars }>, projectId: string, need: ChannelNeed) {
  const refusal = await channelRoleRefusal(c.get('userId'), projectId, need);
  if (!refusal) return;
  throw refusal.code === 'CHANNEL_NO_ROLE' ? forbidden(refusal.detail) : refusedBy(refusal);
}

async function writer(c: Context<{ Variables: AuthVars }>, projectId: string) {
  await mayAct(c, projectId, 'write');
  return writerOf(c);
}

channelProjectRoutes.post('/:id/channel/drafts', projectParam, WRITES, draftBody, async (c) => {
  const { id } = c.req.valid('param');
  const { ecosystem, ...input } = c.req.valid('json');
  return answer(
    c,
    await createDraft({
      projectId: id,
      writer: await writer(c, id),
      ecosystemId: ecosystem,
      input,
    }),
  );
});

// a receiving project named by its slug read "Invalid UUID" alone (dev.721): `to` says what it takes
// and where the sender reads it; any other fault is answered at its path with the body accepted
const handoffBody = zValidator(
  'json',
  channelHandoffRequestSchema,
  (r: { success: boolean; error?: z.core.$ZodError; data?: unknown }, c: Context) => {
    if (r.success || !r.error) return;
    refuseFieldShape(
      r.error.issues,
      r.data,
      'to',
      'BAD_REQUEST',
      `It takes the receiving project's uuid, never its slug or name: GET /api/projects/${c.req.param('id')}/ecosystems lists each project a handoff may go to, as \`peers[].project.id\`.`,
    );
  },
);

// A finding for another project's intake (ISS-1286): filed there as its feedback naming this
// project's item, and recorded on that item with the key it was filed under. Who may hand one is the
// channel's write rule; where it may go is the channel's link (`channel-handoff.ts`).
channelProjectRoutes.post('/:id/channel/handoffs', projectParam, WRITES, handoffBody, async (c) => {
  const { id } = c.req.valid('param');
  const { userId } = await writer(c, id);
  const agency = c.get('agency');
  if (!agency) throw new Error('channel: a handoff reached its handler without an auth gate');
  const outcome = await handOff({
    projectId: id,
    actor: { userId, agency },
    request: c.req.valid('json'),
  });
  if (!outcome.ok) return refused(c, outcome.refusals, 'ECOSYSTEM_REFUSED');
  return c.json({ handoff: outcome.handoff }, outcome.handoff.created ? 201 : 200);
});

channelProjectRoutes.put('/:id/channel/documents/:doc', docParam, WRITES, editBody, async (c) => {
  const { id, doc } = c.req.valid('param');
  return answer(
    c,
    await editDraft({
      projectId: id,
      documentId: doc,
      writer: await writer(c, id),
      input: c.req.valid('json'),
    }),
  );
});

channelProjectRoutes.post('/:id/channel/documents/:doc/submit', docParam, WRITES, async (c) => {
  const { id, doc } = c.req.valid('param');
  return answer(c, await submit({ projectId: id, documentId: doc, writer: await writer(c, id) }));
});

channelProjectRoutes.post(
  '/:id/channel/documents/:doc/withdraw',
  docParam,
  WRITES,
  reasonBody('WITHDRAW_WITHOUT_REASON', 'a withdrawal'),
  async (c) => {
    const { id, doc } = c.req.valid('param');
    return answer(
      c,
      await withdraw({
        projectId: id,
        documentId: doc,
        writer: await writer(c, id),
        reason: c.req.valid('json').reason,
      }),
    );
  },
);

channelProjectRoutes.post(
  '/:id/channel/documents/:doc/supersede',
  docParam,
  WRITES,
  supersedeBody,
  async (c) => {
    const { id, doc } = c.req.valid('param');
    const { by, reason } = c.req.valid('json');
    return answer(
      c,
      await supersede({ projectId: id, documentId: doc, writer: await writer(c, id), by, reason }),
    );
  },
);

channelProjectRoutes.get('/:id/channel/documents/:ref', refParam, READS, noQuery, async (c) => {
  const { id, ref } = c.req.valid('param');
  await mayAct(c, id, 'read');
  const view = await readAs(id, ref);
  const [standing, gates] = await Promise.all([
    standingOf(view),
    openGateQuestionsOf([{ projectId: id, documentId: view.id }]),
  ]);
  return c.json({
    ...viewOf(view),
    side: view.side,
    thread: view.thread,
    hold: view.hold,
    gateQuestionId: gates.get(view.id)?.id ?? null,
    standing: standing
      ? {
          open: standing.open,
          overdue: standing.overdue,
          owner: standing.owner,
          recipients: standing.recipients,
        }
      : null,
  });
});

// Every document published to this side. `owesReply`: a reply is owed now, exactly the documents
// `unanswered` lists. `answered`: a published reply of this side answers it. `overdue`: its due date
// passed with no published reply.
channelProjectRoutes.get('/:id/channel/inbox', projectParam, READS, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  await mayAct(c, id, 'read');
  const entries = await inbox(id);
  return c.json({ documents: inboxView(entries), returned: entries.length });
});

// What this side owes a reply to, the read its master's verdict counts (`masters/owed.ts`),
// reachable by a person's session or token holding the channel read.
channelProjectRoutes.get('/:id/channel/unanswered', projectParam, READS, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  await mayAct(c, id, 'read');
  const documents = unansweredView(await unanswered(id));
  return c.json({ project: id, documents, returned: documents.length });
});

// Who this side may address in its ecosystems' channels, by id, slug and name and nothing else of
// them (ISS-1360): a draft's `to` takes each by its slug or uuid.
channelProjectRoutes.get('/:id/channel/members', projectParam, READS, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  await mayAct(c, id, 'read');
  return c.json(await readChannelMembers(id));
});

channelProjectRoutes.get('/:id/channel/outbox', projectParam, READS, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  await mayAct(c, id, 'read');
  const sent = await outbox(id);
  return c.json({ documents: outboxView(sent), returned: sent.length });
});

channelProjectRoutes.get('/:id/channel/threads/:number', threadParam, READS, noQuery, async (c) => {
  const { id, number } = c.req.valid('param');
  await mayAct(c, id, 'read');
  return c.json(threadView(await threadAs(id, number)));
});

const holdHandler =
  (action: 'hold' | 'release') =>
  async (
    c: Context<{ Variables: AuthVars }>,
    id: string,
    number: string,
    reason: string | undefined,
  ) => {
    await mayAct(c, id, 'read');
    const outcome = await holdOrRelease({
      sideProjectId: id,
      thread: number,
      action,
      writer: await writerOf(c),
      reason,
    });
    if (!outcome.ok) return refused(c, outcome.refusals, 'ECOSYSTEM_REFUSED');
    return c.json(holdView(number, outcome));
  };

const hold = holdHandler('hold');
const release = holdHandler('release');

channelProjectRoutes.post(
  '/:id/channel/threads/:number/hold',
  threadParam,
  HOLDS,
  holdBody,
  (c) => {
    const { id, number } = c.req.valid('param');
    return hold(c, id, number, c.req.valid('json').reason);
  },
);

channelProjectRoutes.post(
  '/:id/channel/threads/:number/release',
  threadParam,
  HOLDS,
  holdBody,
  (c) => {
    const { id, number } = c.req.valid('param');
    return release(c, id, number, c.req.valid('json').reason);
  },
);

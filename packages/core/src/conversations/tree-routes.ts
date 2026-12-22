// The channel receiver's tree doors (`@forge/contracts/conversation-tree:CONVERSATION_TREE_ROUTES`,
// ISS-2039, REQ-143): place a message, read the room's points and the branch of one message, reserve
// and settle an ask, record a decision. Each route validates, calls one function and answers; who may
// reach a room is `access.ts`, which every handler asks before it reads or writes anything.

import {
  archiveRequestSchema,
  PLACE_SHAPE,
  placeRequestSchema,
  RECORD_DECISION_SHAPE,
  RESERVE_ASK_SHAPE,
  recordDecisionRequestSchema,
  reserveAskRequestSchema,
  SENT_ASK_SHAPE,
  SETTLE_ASK_SHAPE,
  sentAskRequestSchema,
  settleAskRequestSchema,
  TREE_ARCHIVE_SHAPE,
  TREE_BRANCH_SHAPE,
  TREE_NODES_SHAPE,
  TREE_PRECEDENTS_SHAPE,
  TREE_REFUSAL_CODES,
  type TreeRefusal,
  treeBranchQuerySchema,
  treeNodesQuerySchema,
  treePrecedentsQuerySchema,
} from '@forge/contracts/conversation-tree';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { chatDoorOfToken } from '../agent-sessions/index.js';
import { currentPatScope } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import { loadProjectAccess } from '../lib/authz.js';
import { refused } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requireDeclared, requiresByRule, requiresOnResolved } from '../permissions/index.js';
import { readableConversation, writableConversation } from './access.js';
import { markArchive, markAskSent, recordDecision, reserveAsk, settleAsk } from './tree-ledgers.js';
import {
  readBranch,
  readEffectiveDecisions,
  readNodes,
  readOpenAsks,
  readPrecedents,
  readUnplaced,
} from './tree-read.js';
import { placeMessage } from './tree-service.js';
import { readTreeShadow } from './tree-shadow.js';
import { channelOf, type TreeOutcome } from './tree-shared.js';

const FALLBACK = TREE_REFUSAL_CODES[0];
const READ = requiresByRule(
  'conversations/access.ts:readableConversation',
  'a reader of the room: a role reaching its derived scope, and a one-to-one room only its people',
);
const WRITE = requiresByRule(
  'conversations/access.ts:writableConversation',
  'a writer in the room: a writing role on its derived scope, and a one-to-one room only its people',
);

const roomParam = zValidator(
  'param',
  z.strictObject({ id: z.uuid() }),
  invalid('invalid path: /api/conversations/<id>/tree/...'),
);
const nodeParam = zValidator(
  'param',
  z.strictObject({ id: z.uuid(), node: z.uuid() }),
  invalid('invalid path: /api/conversations/<id>/tree/nodes/<node id>/archive'),
);
const askParam = zValidator(
  'param',
  z.strictObject({ id: z.uuid(), askId: z.uuid() }),
  invalid('invalid path: /api/conversations/<id>/tree/asks/<ask id>/...'),
);

function answer<T>(c: Context, outcome: TreeOutcome<T>, created = false) {
  if (!outcome.ok) return refused(c, outcome.refusals satisfies TreeRefusal[], FALLBACK);
  return c.json(outcome.value, created ? 201 : 200);
}

/** The room as its reader sees it: scope and shape, for the visibility every read starts from. */
async function viewerOf(id: string) {
  const channel = await channelOf(db, id);
  if (!channel) throw new Error('conversations: a room checked readable vanished');
  return channel;
}

/** Mounted at `/api/conversations`: each path declares its own gate, never `use('*')`. */
export const conversationTreeRoutes = new Hono<{ Variables: AuthVars }>();
conversationTreeRoutes.use('/:id/tree/*', requireAuth(), assertEmailVerified());
conversationTreeRoutes.use('/tree-shadow', requireAuth(), assertEmailVerified());

const SHADOW_SHAPE = '?project=<project id>, ?days=1..90 (default 14)';
conversationTreeRoutes.get(
  '/tree-shadow',
  requiresOnResolved('project.read', 'the project the query names'),
  zValidator(
    'query',
    z.strictObject({
      project: z.uuid(),
      days: z.coerce.number().int().min(1).max(90).default(14),
    }),
    invalid(`invalid query: ${SHADOW_SHAPE}`),
  ),
  async (c) => {
    const { project, days } = c.req.valid('query');
    requireDeclared(await loadProjectAccess(project, c.get('userId')));
    return c.json(await readTreeShadow(project, days));
  },
);

conversationTreeRoutes.post(
  '/:id/tree/place',
  roomParam,
  WRITE,
  strictBody(placeRequestSchema, PLACE_SHAPE),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');
    await writableConversation(id, userId);
    const outcome = await placeMessage(userId, id, c.req.valid('json'));
    return answer(c, outcome, outcome.ok && !outcome.value.already);
  },
);

conversationTreeRoutes.get(
  '/:id/tree/nodes',
  roomParam,
  READ,
  zValidator('query', treeNodesQuerySchema, invalid(`invalid query: ${TREE_NODES_SHAPE}`)),
  async (c) => {
    const { id } = c.req.valid('param');
    await readableConversation(id, c.get('userId'));
    const { state, archived } = c.req.valid('query');
    const states = state === undefined ? undefined : Array.isArray(state) ? state : [state];
    return c.json({ nodes: await readNodes(await viewerOf(id), { states, archived }) });
  },
);

conversationTreeRoutes.get(
  '/:id/tree/branch',
  roomParam,
  READ,
  zValidator('query', treeBranchQuerySchema, invalid(`invalid query: ${TREE_BRANCH_SHAPE}`)),
  async (c) => {
    const { id } = c.req.valid('param');
    await readableConversation(id, c.get('userId'));
    const { message, node, archived } = c.req.valid('query');
    const by = message !== undefined ? { message } : node !== undefined ? { node } : null;
    if (!by)
      throw new Error('conversations: a branch read passed its query without message or node');
    return answer(c, await readBranch(await viewerOf(id), by, { archived }));
  },
);

conversationTreeRoutes.get(
  '/:id/tree/precedents',
  roomParam,
  READ,
  zValidator(
    'query',
    treePrecedentsQuerySchema,
    invalid(`invalid query: ${TREE_PRECEDENTS_SHAPE}`),
  ),
  async (c) => {
    const { id } = c.req.valid('param');
    await readableConversation(id, c.get('userId'));
    return answer(c, await readPrecedents(await viewerOf(id), c.req.valid('query')));
  },
);

conversationTreeRoutes.post(
  '/:id/tree/nodes/:node/archive',
  nodeParam,
  WRITE,
  strictBody(archiveRequestSchema, TREE_ARCHIVE_SHAPE),
  async (c) => {
    const { id, node } = c.req.valid('param');
    await writableConversation(id, c.get('userId'));
    return answer(c, await markArchive(id, node, c.req.valid('json')));
  },
);

conversationTreeRoutes.get('/:id/tree/unplaced', roomParam, READ, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  await readableConversation(id, c.get('userId'));
  return c.json(await readUnplaced(await viewerOf(id)));
});

conversationTreeRoutes.get('/:id/tree/asks', roomParam, READ, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  await readableConversation(id, c.get('userId'));
  return c.json({ asks: await readOpenAsks(await viewerOf(id)) });
});

conversationTreeRoutes.post(
  '/:id/tree/asks',
  roomParam,
  WRITE,
  strictBody(reserveAskRequestSchema, RESERVE_ASK_SHAPE),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');
    await writableConversation(id, userId);
    return answer(c, await reserveAsk(userId, id, c.req.valid('json')), true);
  },
);

conversationTreeRoutes.post(
  '/:id/tree/asks/:askId/sent',
  askParam,
  WRITE,
  strictBody(sentAskRequestSchema, SENT_ASK_SHAPE),
  async (c) => {
    const { id, askId } = c.req.valid('param');
    await writableConversation(id, c.get('userId'));
    return answer(c, await markAskSent(id, askId, c.req.valid('json')));
  },
);

conversationTreeRoutes.post(
  '/:id/tree/asks/:askId/settle',
  askParam,
  WRITE,
  strictBody(settleAskRequestSchema, SETTLE_ASK_SHAPE),
  async (c) => {
    const { id, askId } = c.req.valid('param');
    await writableConversation(id, c.get('userId'));
    return answer(c, await settleAsk(id, askId, c.req.valid('json')));
  },
);

conversationTreeRoutes.get('/:id/tree/decisions', roomParam, READ, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  await readableConversation(id, c.get('userId'));
  return c.json({ decisions: await readEffectiveDecisions(await viewerOf(id)) });
});

conversationTreeRoutes.post(
  '/:id/tree/decisions',
  roomParam,
  WRITE,
  strictBody(recordDecisionRequestSchema, RECORD_DECISION_SHAPE),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');
    await writableConversation(id, userId);
    // a chat credential (a room's receiver) records a decision only as the person it answers: the
    // door still weighs their message and who may replace what stands, and no one else is recorded
    const scope = currentPatScope();
    const asChat = scope ? (await chatDoorOfToken(scope.tokenId)) !== null : false;
    const outcome = await recordDecision(userId, id, c.req.valid('json'), {
      onlyAsActor: asChat,
    });
    return answer(c, outcome, outcome.ok && !outcome.value.already);
  },
);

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
  TREE_MESSAGE_SHAPE,
  TREE_NODES_SHAPE,
  TREE_PRECEDENTS_SHAPE,
  TREE_REFUSAL_CODES,
  type TreeRefusal,
  treeBranchQuerySchema,
  treeMessageQuerySchema,
  treeNodesQuerySchema,
  treePrecedentsQuerySchema,
  treeRoomUnknown,
} from '@forge/contracts/conversation-tree';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/client.js';
import { loadProjectAccess } from '../lib/authz.js';
import { refused } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requireDeclared, requiresByRule, requiresOnResolved } from '../permissions/index.js';
import { readableConversation, writableConversation } from './access.js';
import { getConversation } from './store.js';
import { markArchive, markAskSent, recordDecision, reserveAsk, settleAsk } from './tree-ledgers.js';
import {
  nodeOfPlaced,
  outsidePlacement,
  type PlacedReach,
  readableOrPlaced,
  writableAsk,
  writableOrPlaced,
} from './tree-placed.js';
import {
  readBranch,
  readEffectiveDecisions,
  readNodePage,
  readOpenAsks,
  readPrecedents,
  readUnplaced,
} from './tree-read.js';
import { placeMessage } from './tree-service.js';
import { readTreeShadow } from './tree-shadow.js';
import { channelOf, messagesByExternalId, refuse, type TreeOutcome } from './tree-shared.js';

const FALLBACK = TREE_REFUSAL_CODES[0];
const READ_PLACED = requiresByRule(
  'conversations/tree-placed.ts:readableOrPlaced',
  'a reader of the room, or a reader of a project a message of it is placed on, for that message alone',
);
const WRITE_PLACED = requiresByRule(
  'conversations/tree-placed.ts:writableOrPlaced',
  "a writer in the room, or a writer of a project a message of it is placed on, placing that message and touching only its project's points",
);
const WRITE_OWN_ASK = requiresByRule(
  'conversations/tree-placed.ts:writableAsk',
  "a writer in the room, a writer of a project a message of it is placed on, or a writer of the ask's own project, for that project's asks alone",
);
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
async function viewerOf(id: string, placed: PlacedReach | null = null) {
  const channel = await channelOf(db, id);
  if (!channel) throw new Error('conversations: a room checked readable vanished');
  return placed ? { ...channel, scope: placed.projects } : channel;
}

/** Mounted at `/api/conversations`: each path declares its own gate, never `use('*')`. */
export const conversationTreeRoutes = new Hono<{ Variables: AuthVars }>();
conversationTreeRoutes.use('/:id/tree/*', requireAuth(), assertEmailVerified(), async (c, next) => {
  const id = c.req.param('id');
  if (id && z.uuid().safeParse(id).success && !(await getConversation(id)))
    return refused(c, [treeRoomUnknown(id)], FALLBACK);
  await next();
});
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
  WRITE_PLACED,
  strictBody(placeRequestSchema, PLACE_SHAPE),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');
    const body = c.req.valid('json');
    const { placed } = await writableOrPlaced(id, userId, c.get('onBehalfOf'));
    if (placed && !placed.messages.includes(body.message))
      outsidePlacement(id, placed, `message ${body.message}`);
    for (const act of placed ? body.acts : []) {
      const touched = [
        'node' in act ? act.node : null,
        act.act === 'reparent' ? act.parent : null,
      ].filter((n): n is string => typeof n === 'string');
      for (const node of touched)
        if (placed && !(await nodeOfPlaced(id, node, placed)))
          outsidePlacement(id, placed, `point ${node}`);
    }
    const outcome = await placeMessage(userId, id, body);
    return answer(c, outcome, outcome.ok && !outcome.value.already);
  },
);

conversationTreeRoutes.get(
  '/:id/tree/nodes',
  roomParam,
  READ_PLACED,
  zValidator('query', treeNodesQuerySchema, invalid(`invalid query: ${TREE_NODES_SHAPE}`)),
  async (c) => {
    const { id } = c.req.valid('param');
    const { placed } = await readableOrPlaced(id, c.get('userId'), c.get('onBehalfOf'));
    const { state, archived, across, after } = c.req.valid('query');
    const states = state === undefined ? undefined : Array.isArray(state) ? state : [state];
    const projects = placed?.projects;
    return c.json(
      await readNodePage(await viewerOf(id, placed), { states, archived, across, after, projects }),
    );
  },
);

conversationTreeRoutes.get(
  '/:id/tree/branch',
  roomParam,
  READ_PLACED,
  zValidator('query', treeBranchQuerySchema, invalid(`invalid query: ${TREE_BRANCH_SHAPE}`)),
  async (c) => {
    const { id } = c.req.valid('param');
    const { placed } = await readableOrPlaced(id, c.get('userId'), c.get('onBehalfOf'));
    const { message, node, archived } = c.req.valid('query');
    const by = message !== undefined ? { message } : node !== undefined ? { node } : null;
    if (!by)
      throw new Error('conversations: a branch read passed its query without message or node');
    if (placed && message !== undefined && !placed.messages.includes(message))
      outsidePlacement(id, placed, `message ${message}`);
    if (placed && node !== undefined && !(await nodeOfPlaced(id, node, placed)))
      outsidePlacement(id, placed, `point ${node}`);
    return answer(
      c,
      await readBranch(await viewerOf(id, placed), by, {
        archived,
        ...(placed ? { cited: placed.messages } : {}),
      }),
    );
  },
);

conversationTreeRoutes.get(
  '/:id/tree/precedents',
  roomParam,
  READ_PLACED,
  zValidator(
    'query',
    treePrecedentsQuerySchema,
    invalid(`invalid query: ${TREE_PRECEDENTS_SHAPE}`),
  ),
  async (c) => {
    const { id } = c.req.valid('param');
    const { placed } = await readableOrPlaced(id, c.get('userId'), c.get('onBehalfOf'));
    return answer(c, await readPrecedents(await viewerOf(id, placed), c.req.valid('query')));
  },
);

conversationTreeRoutes.post(
  '/:id/tree/nodes/:node/archive',
  nodeParam,
  WRITE,
  strictBody(archiveRequestSchema, TREE_ARCHIVE_SHAPE),
  async (c) => {
    const { id, node } = c.req.valid('param');
    await writableConversation(id, c.get('userId'), c.get('onBehalfOf'));
    return answer(c, await markArchive(id, node, c.req.valid('json')));
  },
);

conversationTreeRoutes.get(
  '/:id/tree/message',
  roomParam,
  READ_PLACED,
  zValidator('query', treeMessageQuerySchema, invalid(`invalid query: ${TREE_MESSAGE_SHAPE}`)),
  async (c) => {
    const { id } = c.req.valid('param');
    const { placed } = await readableOrPlaced(id, c.get('userId'), c.get('onBehalfOf'));
    const { externalId } = c.req.valid('query');
    const all = await messagesByExternalId(db, id, externalId);
    const messages = placed ? all.filter((m) => placed.messages.includes(m.id)) : all;
    if (placed && all.length > 0 && messages.length === 0)
      outsidePlacement(id, placed, `the message ${externalId}`);
    if (messages.length === 0) {
      return answer(
        c,
        refuse(
          'TREE_MESSAGE_UNKNOWN',
          '/externalId',
          `${externalId} is the external id of no message of this room: name the id the chat shows for a message written here`,
        ),
      );
    }
    return c.json({ messages });
  },
);

conversationTreeRoutes.get('/:id/tree/unplaced', roomParam, READ, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  await readableConversation(id, c.get('userId'), c.get('onBehalfOf'));
  return c.json(await readUnplaced(await viewerOf(id)));
});

conversationTreeRoutes.get('/:id/tree/asks', roomParam, READ_PLACED, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  const { placed } = await readableOrPlaced(id, c.get('userId'), c.get('onBehalfOf'));
  return c.json({ asks: await readOpenAsks(await viewerOf(id, placed)) });
});

conversationTreeRoutes.post(
  '/:id/tree/asks',
  roomParam,
  WRITE_PLACED,
  strictBody(reserveAskRequestSchema, RESERVE_ASK_SHAPE),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');
    const body = c.req.valid('json');
    const { placed } = await writableOrPlaced(id, userId, c.get('onBehalfOf'));
    if (placed && body.node && !(await nodeOfPlaced(id, body.node, placed)))
      outsidePlacement(id, placed, `point ${body.node}`);
    const scope = placed ? { scope: placed.projects } : {};
    return answer(c, await reserveAsk(userId, id, { ...body, ...scope }), true);
  },
);

conversationTreeRoutes.post(
  '/:id/tree/asks/:askId/sent',
  askParam,
  WRITE_OWN_ASK,
  strictBody(sentAskRequestSchema, SENT_ASK_SHAPE),
  async (c) => {
    const { id, askId } = c.req.valid('param');
    await writableAsk(id, askId, c.get('userId'), c.get('onBehalfOf'));
    return answer(c, await markAskSent(id, askId, c.req.valid('json')));
  },
);

conversationTreeRoutes.post(
  '/:id/tree/asks/:askId/settle',
  askParam,
  WRITE_OWN_ASK,
  strictBody(settleAskRequestSchema, SETTLE_ASK_SHAPE),
  async (c) => {
    const { id, askId } = c.req.valid('param');
    await writableAsk(id, askId, c.get('userId'), c.get('onBehalfOf'));
    return answer(c, await settleAsk(id, askId, c.req.valid('json')));
  },
);

conversationTreeRoutes.get('/:id/tree/decisions', roomParam, READ_PLACED, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  const { placed } = await readableOrPlaced(id, c.get('userId'), c.get('onBehalfOf'));
  return c.json({
    decisions: await readEffectiveDecisions(await viewerOf(id, placed), placed?.messages),
  });
});

conversationTreeRoutes.post(
  '/:id/tree/decisions',
  roomParam,
  WRITE_PLACED,
  strictBody(recordDecisionRequestSchema, RECORD_DECISION_SHAPE),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');
    const body = c.req.valid('json');
    const { placed } = await writableOrPlaced(id, userId, c.get('onBehalfOf'));
    if (placed && body.node && !(await nodeOfPlaced(id, body.node, placed)))
      outsidePlacement(id, placed, `point ${body.node}`);
    const within = placed ? { within: placed.projects } : {};
    const outcome = await recordDecision(userId, id, { ...body, ...within });
    return answer(c, outcome, outcome.ok && !outcome.value.already);
  },
);

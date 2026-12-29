// One placed message's branch and its room's standing asks and decisions (`tree-read.ts:readBranch`,
// `roomStanding`), read for the messages of many rooms at once: each step one statement whatever the
// number of rooms, filtered per room after it by the same rule each room's own read applies before
// it (ISS-2304 round 16).

import type {
  TreeAskView,
  TreeDecisionView,
  TreeNodeView,
} from '@forge/contracts/conversation-tree';
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  conversationAsks,
  conversationDecisions,
  conversationNodes,
  conversationPlacements,
} from '../db/schema-conversation-tree.js';
import { conversationMessages, conversations } from '../db/schema-conversations.js';
import { derivedScopes } from './scope.js';
import { askView, decisionView, nodeView } from './tree-shared.js';

interface Room {
  id: string;
  shape: string;
  scope: readonly string[];
}

export interface PlacedBranch {
  path: TreeNodeView[];
  details: TreeNodeView[];
  openAsks: TreeAskView[];
  decisions: TreeDecisionView[];
}

export const branchAt = (conversation: string, message: string) =>
  `${conversation}\u0000${message}`;

async function roomsOf(ids: readonly string[]): Promise<Map<string, Room>> {
  const [rows, scopes] = await Promise.all([
    db
      .select({ id: conversations.id, shape: conversations.shape })
      .from(conversations)
      .where(inArray(conversations.id, [...ids])),
    derivedScopes(ids),
  ]);
  return new Map(rows.map((r) => [r.id, { ...r, scope: scopes.get(r.id) ?? [] }]));
}

/** `tree-read.ts:visibleIn` and `inProjects` over a row in hand. */
const seenIn = (
  room: Room,
  row: { conversationId: string; visibility: string; projectId: string },
  projectWide: boolean,
): boolean =>
  room.scope.includes(row.projectId) &&
  (row.conversationId === room.id ||
    (room.shape !== 'direct' && row.visibility === 'group' && projectWide));

async function standingsOf(rooms: readonly Room[]) {
  const scope = [...new Set(rooms.flatMap((r) => r.scope))];
  if (scope.length === 0) return { asks: [], decisions: [] };
  const own = rooms.map((r) => r.id);
  const [asks, decisions] = await Promise.all([
    db
      .select()
      .from(conversationAsks)
      .where(
        and(
          inArray(conversationAsks.state, ['reserved', 'sent']),
          inArray(conversationAsks.projectId, scope),
          or(
            inArray(conversationAsks.conversationId, own),
            and(
              eq(conversationAsks.visibility, 'group'),
              sql`${conversationAsks.personKey} LIKE 'user:%'`,
            ),
          ),
        ),
      )
      .orderBy(asc(conversationAsks.reservedAt)),
    db
      .select()
      .from(conversationDecisions)
      .where(
        and(
          eq(conversationDecisions.state, 'effective'),
          inArray(conversationDecisions.projectId, scope),
          or(
            inArray(conversationDecisions.conversationId, own),
            and(
              eq(conversationDecisions.visibility, 'group'),
              isNotNull(conversationDecisions.decidedByUserId),
            ),
          ),
        ),
      )
      .orderBy(asc(conversationDecisions.createdAt)),
  ]);
  return { asks, decisions };
}

/** Each placed node's main branch (its path from the root) and its open details, by node id. */
async function branchesOf(
  nodeIds: readonly string[],
): Promise<Map<string, { path: TreeNodeView[]; details: TreeNodeView[] }>> {
  if (nodeIds.length === 0) return new Map();
  const up = await db.execute<{ start: string; id: string }>(sql`
    WITH RECURSIVE up AS (
      SELECT id AS start, id, parent_id, 0 AS depth FROM conversation_nodes
       WHERE id = ANY(${sql.param([...nodeIds])}::uuid[])
      UNION ALL
      SELECT up.start, n.id, n.parent_id, up.depth + 1 FROM conversation_nodes n JOIN up ON n.id = up.parent_id
    )
    SELECT start, id FROM up ORDER BY start, depth DESC
  `);
  const rows = await db
    .select()
    .from(conversationNodes)
    .where(
      or(
        inArray(conversationNodes.id, [...new Set(up.map((u) => u.id))]),
        and(inArray(conversationNodes.parentId, [...nodeIds]), isNull(conversationNodes.closedAt)),
      ),
    )
    .orderBy(asc(conversationNodes.createdAt));
  const byId = new Map(rows.map((r) => [r.id, nodeView(r)]));
  return new Map(
    nodeIds.map((node) => [
      node,
      {
        path: up.flatMap((u) => (u.start === node ? (byId.get(u.id) ?? []) : [])),
        details: rows.filter((r) => r.parentId === node && r.closedAt === null).map(nodeView),
      },
    ]),
  );
}

/**
 * The branch of each asked inbound message the tree holds a placement of, with its room's standing
 * asks and decisions, keyed by `branchAt`; a message not inbound to its room, or not placed, has none.
 */
export async function placedBranchesEach(
  asked: readonly { conversation: string; message: string }[],
): Promise<Map<string, PlacedBranch>> {
  const out = new Map<string, PlacedBranch>();
  if (asked.length === 0) return out;
  const rooms = await roomsOf([...new Set(asked.map((a) => a.conversation))]);
  const standing = standingsOf([...rooms.values()]);
  standing.catch(() => undefined);
  const messageIds = [...new Set(asked.map((a) => a.message))];
  const [messages, placements] = await Promise.all([
    db
      .select({ id: conversationMessages.id, conversation: conversationMessages.conversationId })
      .from(conversationMessages)
      .where(
        and(inArray(conversationMessages.id, messageIds), eq(conversationMessages.role, 'user')),
      ),
    db
      .select({
        conversation: conversationPlacements.conversationId,
        message: conversationPlacements.messageId,
        node: conversationPlacements.nodeId,
      })
      .from(conversationPlacements)
      .where(inArray(conversationPlacements.messageId, messageIds))
      .orderBy(sql`${conversationPlacements.revision} desc`, asc(conversationPlacements.ord)),
  ]);
  const inbound = new Set(messages.map((m) => branchAt(m.conversation, m.id)));
  const nodeOf = new Map<string, string>();
  for (const p of placements) {
    const at = branchAt(p.conversation, p.message);
    if (!nodeOf.has(at)) nodeOf.set(at, p.node);
  }
  const placed = asked.filter(
    (a) => rooms.has(a.conversation) && inbound.has(branchAt(a.conversation, a.message)),
  );
  const nodes = [
    ...new Set(placed.flatMap((a) => nodeOf.get(branchAt(a.conversation, a.message)) ?? [])),
  ];
  const [branches, { asks, decisions }] = await Promise.all([branchesOf(nodes), standing]);
  for (const a of placed) {
    const at = branchAt(a.conversation, a.message);
    const node = nodeOf.get(at);
    const room = rooms.get(a.conversation) as Room;
    const branch = node ? branches.get(node) : undefined;
    if (!branch) continue;
    out.set(at, {
      path: branch.path,
      details: branch.details.filter((d) => !d.archived),
      openAsks: asks.filter((r) => seenIn(room, r, r.personKey.startsWith('user:'))).map(askView),
      decisions: decisions
        .filter((r) => seenIn(room, r, r.decidedByUserId !== null))
        .map(decisionView),
    });
  }
  return out;
}

// What the receiver reads of its room's tree (ISS-2039, REQ-143 BC-9): its points, one message's main
// branch, the asks and decisions that stand, and the messages not yet placed. Every query is
// filtered by who is reading BEFORE it runs: a row born in a one-to-one room is selected for that
// room alone, so a group room's answer is never handed a private row to drop afterwards.

import type {
  TreeAskView,
  TreeBranchView,
  TreeDecisionView,
  TreeNodeState,
  TreeNodeView,
  UnplacedView,
} from '@forge/contracts/conversation-tree';
import { TREE_LIMITS } from '@forge/contracts/conversation-tree';
import { and, asc, eq, inArray, isNull, notExists, or, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  conversationAsks,
  conversationDecisions,
  conversationNodes,
  conversationPlacements,
} from '../db/schema-conversation-tree.js';
import { conversationMessages } from '../db/schema-conversations.js';
import {
  askView,
  type Channel,
  channelOf,
  decisionView,
  nodeView,
  refuse,
  type TreeOutcome,
} from './tree-shared.js';

/**
 * The rows a reader in `viewer` may be handed: its own room's, and a group room's to another group
 * room. Built into the WHERE of every read below; `tree-rules.ts:visibleTo` is the same rule over a
 * row already in hand, kept for the tests that hold the two together.
 */
function visibleIn(
  viewer: Pick<Channel, 'id' | 'shape'>,
  cols: { conversationId: Parameters<typeof eq>[0]; visibility: Parameters<typeof eq>[0] },
): SQL {
  const own = eq(cols.conversationId, viewer.id);
  if (viewer.shape === 'direct') return own;
  return or(own, eq(cols.visibility, 'group')) as SQL;
}

const inProjects = (col: Parameters<typeof eq>[0], scope: readonly string[]): SQL =>
  scope.length === 0 ? sql`false` : (inArray(col as never, [...scope]) as SQL);

export async function readNodes(
  viewer: Channel,
  opts: {
    states?: readonly TreeNodeState[] | undefined;
    scope?: 'channel' | 'project' | undefined;
  },
): Promise<TreeNodeView[]> {
  const states = opts.states && opts.states.length > 0 ? [...opts.states] : ['open', 'waiting'];
  const where =
    opts.scope === 'project'
      ? and(
          inProjects(conversationNodes.projectId, viewer.scope),
          visibleIn(viewer, conversationNodes),
        )
      : eq(conversationNodes.conversationId, viewer.id);
  const rows = await db
    .select()
    .from(conversationNodes)
    .where(and(where, inArray(conversationNodes.state, states as TreeNodeState[])))
    .orderBy(asc(conversationNodes.createdAt))
    .limit(TREE_LIMITS.listMax);
  return rows.map(nodeView);
}

export async function readOpenAsks(viewer: Channel): Promise<TreeAskView[]> {
  const rows = await db
    .select()
    .from(conversationAsks)
    .where(
      and(
        inArray(conversationAsks.state, ['reserved', 'sent']),
        inProjects(conversationAsks.projectId, viewer.scope),
        visibleIn(viewer, conversationAsks),
      ),
    )
    .orderBy(asc(conversationAsks.reservedAt))
    .limit(TREE_LIMITS.listMax);
  return rows.map(askView);
}

export async function readEffectiveDecisions(viewer: Channel): Promise<TreeDecisionView[]> {
  const rows = await db
    .select()
    .from(conversationDecisions)
    .where(
      and(
        eq(conversationDecisions.state, 'effective'),
        inProjects(conversationDecisions.projectId, viewer.scope),
        visibleIn(viewer, conversationDecisions),
      ),
    )
    .orderBy(asc(conversationDecisions.createdAt))
    .limit(TREE_LIMITS.listMax);
  return rows.map(decisionView);
}

/** The inbound messages of the room no placement covers, oldest first. */
export async function readUnplaced(viewer: Channel): Promise<UnplacedView> {
  const rows = await db
    .select({
      id: conversationMessages.id,
      seq: conversationMessages.seq,
      at: conversationMessages.createdAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, viewer.id),
        eq(conversationMessages.role, 'user'),
        notExists(
          db
            .select({ one: sql`1` })
            .from(conversationPlacements)
            .where(eq(conversationPlacements.messageId, conversationMessages.id)),
        ),
      ),
    )
    .orderBy(asc(conversationMessages.seq))
    .limit(TREE_LIMITS.listMax);
  return {
    conversation: viewer.id,
    messages: rows.map((r) => ({ id: r.id, seq: r.seq, at: r.at.toISOString() })),
  };
}

/**
 * One message's main branch: the path from the root to the point it was placed on, that point's
 * details, and what stands beside it (asks still outstanding, decisions still effective). An
 * unplaced message answers an empty path with `placed: false`, which is the fact a caller needs.
 * Whether to read an earlier or a later branch is the agent's: `readNodes` lists the room's points.
 */
export async function readBranch(
  viewer: Channel,
  messageId: string,
): Promise<TreeOutcome<TreeBranchView>> {
  const [message] = await db
    .select({ id: conversationMessages.id, seq: conversationMessages.seq })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.id, messageId),
        eq(conversationMessages.conversationId, viewer.id),
        eq(conversationMessages.role, 'user'),
      ),
    )
    .limit(1);
  if (!message) {
    return refuse(
      'TREE_MESSAGE_UNKNOWN',
      '/message',
      `${messageId} is no inbound message of this room: send the transcript id of a message a person wrote here`,
    );
  }
  const [placement] = await db
    .select({ nodeId: conversationPlacements.nodeId })
    .from(conversationPlacements)
    .where(
      and(
        eq(conversationPlacements.conversationId, viewer.id),
        eq(conversationPlacements.messageId, message.id),
      ),
    )
    .orderBy(sql`${conversationPlacements.revision} desc`, asc(conversationPlacements.ord))
    .limit(1);
  const [asks, decisions] = await Promise.all([
    readOpenAsks(viewer),
    readEffectiveDecisions(viewer),
  ]);
  if (!placement) {
    return {
      ok: true,
      value: {
        message: { ...message, placed: false },
        path: [],
        details: [],
        openAsks: asks,
        decisions,
      },
    };
  }
  const path = await db.execute<{ id: string }>(sql`
    WITH RECURSIVE up AS (
      SELECT id, parent_id, 0 AS depth FROM conversation_nodes WHERE id = ${placement.nodeId}
      UNION ALL
      SELECT n.id, n.parent_id, up.depth + 1 FROM conversation_nodes n JOIN up ON n.id = up.parent_id
    )
    SELECT id FROM up ORDER BY depth DESC
  `);
  const ids = path.map((p) => p.id);
  const pathRows = ids.length
    ? await db.select().from(conversationNodes).where(inArray(conversationNodes.id, ids))
    : [];
  const byId = new Map(pathRows.map((r) => [r.id, r]));
  const details = await db
    .select()
    .from(conversationNodes)
    .where(
      and(eq(conversationNodes.parentId, placement.nodeId), isNull(conversationNodes.closedAt)),
    )
    .orderBy(asc(conversationNodes.createdAt))
    .limit(TREE_LIMITS.listMax);
  return {
    ok: true,
    value: {
      message: { ...message, placed: true },
      path: ids.flatMap((id) => {
        const r = byId.get(id);
        return r ? [nodeView(r)] : [];
      }),
      details: details.map(nodeView),
      openAsks: asks,
      decisions,
    },
  };
}

export { channelOf };

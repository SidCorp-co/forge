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
  TreePrecedentsView,
  UnplacedView,
} from '@forge/contracts/conversation-tree';
import { TREE_ARCHIVE_IDLE_MS, TREE_LIMITS } from '@forge/contracts/conversation-tree';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  not,
  notExists,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  conversationAsks,
  conversationDecisions,
  conversationNodes,
  conversationPlacements,
} from '../db/schema-conversation-tree.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { ENDED_STATES, type PrecedentMatch, precedentMatchOf, precedentRank } from './tree-rules.js';
import {
  askView,
  type Channel,
  channelOf,
  decisionView,
  nodeView,
  refuse,
  resolvePerson,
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

/**
 * Archive v1 as a predicate (`tree-rules.ts:isArchived` is the same rule over a row in hand): the
 * point has ended, carries the marker, and was last touched one interval ago or more.
 */
const archivedNow = (): SQL =>
  and(
    inArray(conversationNodes.state, [...ENDED_STATES]),
    isNotNull(conversationNodes.archiveMarkedAt),
    lte(conversationNodes.lastTouchedAt, new Date(Date.now() - TREE_ARCHIVE_IDLE_MS)),
  ) as SQL;

/** What a read of points leaves out by default: the archived ones, which are fetched on request. */
const archivedFilter = (mode: 'include' | 'only' | undefined): SQL | undefined =>
  mode === 'include' ? undefined : mode === 'only' ? archivedNow() : not(archivedNow());

export async function readNodes(
  viewer: Channel,
  opts: {
    states?: readonly TreeNodeState[] | undefined;
    scope?: 'channel' | 'project' | undefined;
    archived?: 'include' | 'only' | undefined;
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
    .where(
      and(
        where,
        inArray(conversationNodes.state, states as TreeNodeState[]),
        archivedFilter(opts.archived),
      ),
    )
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
 * One branch of the room's tree, read by the message it was placed for (what the agent reads before
 * answering it) or by any point of the room (an earlier or a later branch the agent chose to dig
 * into): the path from the root to the point, that point's details, and what stands beside it (asks
 * still outstanding, decisions still effective). An unplaced message answers an empty path with
 * `placed: false`, which is the fact a caller needs. Archived details are left out and counted, and
 * come back with `archived: 'include'`. Which branch to read is the agent's: `readNodes` lists the
 * room's points, and nothing here picks one.
 */
export async function readBranch(
  viewer: Channel,
  by: { message: string } | { node: string },
  opts: { archived?: 'include' | undefined } = {},
): Promise<TreeOutcome<TreeBranchView>> {
  let message: { id: string; seq: number } | null = null;
  let nodeId: string | null = null;
  if ('message' in by) {
    const [row] = await db
      .select({ id: conversationMessages.id, seq: conversationMessages.seq })
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.id, by.message),
          eq(conversationMessages.conversationId, viewer.id),
          eq(conversationMessages.role, 'user'),
        ),
      )
      .limit(1);
    if (!row) {
      return refuse(
        'TREE_MESSAGE_UNKNOWN',
        '/message',
        `${by.message} is no inbound message of this room: send the transcript id of a message a person wrote here`,
      );
    }
    message = row;
    const [placement] = await db
      .select({ nodeId: conversationPlacements.nodeId })
      .from(conversationPlacements)
      .where(
        and(
          eq(conversationPlacements.conversationId, viewer.id),
          eq(conversationPlacements.messageId, row.id),
        ),
      )
      .orderBy(sql`${conversationPlacements.revision} desc`, asc(conversationPlacements.ord))
      .limit(1);
    nodeId = placement?.nodeId ?? null;
  } else {
    const [row] = await db
      .select({ id: conversationNodes.id })
      .from(conversationNodes)
      .where(
        and(eq(conversationNodes.id, by.node), eq(conversationNodes.conversationId, viewer.id)),
      )
      .limit(1);
    if (!row) {
      return refuse(
        'TREE_NODE_UNKNOWN',
        '/node',
        `${by.node} is no point of this room's tree: list its points with GET /api/conversations/${viewer.id}/tree/nodes`,
      );
    }
    nodeId = row.id;
  }
  const [asks, decisions] = await Promise.all([
    readOpenAsks(viewer),
    readEffectiveDecisions(viewer),
  ]);
  const view = (m: typeof message) => (m ? { ...m, placed: nodeId !== null } : null);
  if (!nodeId) {
    return {
      ok: true,
      value: {
        message: view(message),
        path: [],
        details: [],
        archivedLeftOut: 0,
        openAsks: asks,
        decisions,
      },
    };
  }
  const path = await db.execute<{ id: string }>(sql`
    WITH RECURSIVE up AS (
      SELECT id, parent_id, 0 AS depth FROM conversation_nodes WHERE id = ${nodeId}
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
  const detailRows = await db
    .select()
    .from(conversationNodes)
    .where(and(eq(conversationNodes.parentId, nodeId), isNull(conversationNodes.closedAt)))
    .orderBy(asc(conversationNodes.createdAt))
    .limit(TREE_LIMITS.listMax);
  const details = detailRows.map(nodeView);
  const shown = opts.archived === 'include' ? details : details.filter((d) => !d.archived);
  return {
    ok: true,
    value: {
      message: view(message),
      path: ids.flatMap((id) => {
        const r = byId.get(id);
        return r ? [nodeView(r)] : [];
      }),
      details: shown,
      archivedLeftOut: details.length - shown.length,
      openAsks: asks,
      decisions,
    },
  };
}

/**
 * The precedents that cover a case, before a question to a person (REQ-143 BC-7): the effective
 * decisions of this room's projects that this room may read, matched by the kind of choice, the
 * subject's words and the person, best first. The ledger holds what people decided in rooms; the
 * owner's agreed precedents are rules, read apart (`alsoRead`). Whether one covers the case, in its
 * scope and under its conditions, is the agent's reading of the statement it gets back.
 */
export async function readPrecedents(
  viewer: Channel,
  q: {
    kind?: string | undefined;
    subject?: string | undefined;
    person?: string | undefined;
    project?: string | undefined;
  },
): Promise<TreeOutcome<TreePrecedentsView>> {
  let personKey: string | undefined;
  if (q.person !== undefined) {
    const who = await resolvePerson(db, viewer, q.person, '/person');
    if ('refusal' in who) return { ok: false, refusals: [who.refusal] };
    personKey = who.person.key;
  }
  if (q.project !== undefined && !viewer.scope.includes(q.project)) {
    return refuse(
      'TREE_PROJECT_INVALID',
      '/project',
      `project ${q.project} is not one this room is about; its scope is ${viewer.scope.join(', ') || 'empty'}`,
    );
  }
  const scope = q.project ? [q.project] : viewer.scope;
  const rows = await db
    .select()
    .from(conversationDecisions)
    .where(
      and(
        eq(conversationDecisions.state, 'effective'),
        inProjects(conversationDecisions.projectId, scope),
        visibleIn(viewer, conversationDecisions),
      ),
    )
    .orderBy(desc(conversationDecisions.createdAt))
    .limit(500);
  const hits = rows.flatMap((row) => {
    const matchedOn: PrecedentMatch[] = precedentMatchOf(row, {
      kind: q.kind,
      subject: q.subject,
      personKey,
    });
    return matchedOn.length > 0 ? [{ row, matchedOn }] : [];
  });
  hits.sort((a, b) => precedentRank(b.matchedOn) - precedentRank(a.matchedOn));
  return {
    ok: true,
    value: {
      precedents: hits
        .slice(0, TREE_LIMITS.precedentsMax)
        .map((h) => ({ ...decisionView(h.row), matchedOn: h.matchedOn })),
      alsoRead:
        "the owner's agreed precedents are the project's knowledge rules whose slug starts `precedent-`, and the cases it settles on its own are listed in `low-impact-cases`: search them with the person's words and the case's before you conclude none covers it",
    },
  };
}

export { channelOf };

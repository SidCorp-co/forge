// What the receiver reads of its room's tree (ISS-2039, REQ-143 BC-9): its points, one message's main
// branch, the asks and decisions that stand, and the messages not yet placed. Every query is
// filtered by who is reading BEFORE it runs: a row born in a one-to-one room is selected for that

import type {
  TreeAskView,
  TreeBranchView,
  TreeDecisionView,
  TreeNodeState,
  TreeNodesView,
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
import {
  ENDED_STATES,
  type PrecedentMatch,
  precedentMatchOf,
  precedentRank,
  projectRefusalDetail,
} from './tree-rules.js';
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

function visibleIn(
  viewer: Pick<Channel, 'id' | 'shape'>,
  cols: { conversationId: Parameters<typeof eq>[0]; visibility: Parameters<typeof eq>[0] },
  projectWide?: SQL,
): SQL {
  const own = eq(cols.conversationId, viewer.id);
  if (viewer.shape === 'direct' || !projectWide) return own;
  return or(own, and(eq(cols.visibility, 'group'), projectWide)) as SQL;
}

const projectWideAsk = sql`${conversationAsks.personKey} LIKE 'user:%'`;
const projectWideDecision = isNotNull(conversationDecisions.decidedByUserId);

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

const archivedFilter = (mode: 'include' | 'only' | undefined): SQL | undefined =>
  mode === 'include' ? undefined : mode === 'only' ? archivedNow() : not(archivedNow());

type NodesOptions = {
  states?: readonly TreeNodeState[] | undefined;
  archived?: 'include' | 'only' | undefined;
  across?: 'room' | undefined;
  after?: string | undefined;
  /** A placed reader sees only the points of the projects it is placed on (ISS-2288 c114). */
  projects?: readonly string[] | undefined;
};

export async function readNodePage(viewer: Channel, opts: NodesOptions): Promise<TreeNodesView> {
  const states = opts.states && opts.states.length > 0 ? [...opts.states] : ['open', 'waiting'];
  const threads = opts.across === 'room' ? [viewer.id, ...viewer.siblings] : [viewer.id];
  const after = opts.after
    ? sql`(${conversationNodes.createdAt}, ${conversationNodes.id}) > (SELECT n.created_at, n.id FROM conversation_nodes n WHERE n.id = ${opts.after} AND ${inArray(sql`n.conversation_id`, threads)})`
    : undefined;
  const rows = await db
    .select()
    .from(conversationNodes)
    .where(
      and(
        inArray(conversationNodes.conversationId, threads),
        inArray(conversationNodes.state, states as TreeNodeState[]),
        archivedFilter(opts.archived),
        after,
        opts.projects ? inArray(conversationNodes.projectId, [...opts.projects]) : undefined,
      ),
    )
    .orderBy(asc(conversationNodes.createdAt), asc(conversationNodes.id))
    .limit(TREE_LIMITS.listMax + 1);
  const nodes = rows.slice(0, TREE_LIMITS.listMax).map(nodeView);
  const capped = rows.length > nodes.length;
  return { nodes, capped, next: capped ? (nodes.at(-1)?.id ?? null) : null };
}

export async function readNodes(viewer: Channel, opts: NodesOptions): Promise<TreeNodeView[]> {
  return (await readNodePage(viewer, opts)).nodes;
}

export async function readEveryNode(viewer: Channel, opts: NodesOptions): Promise<TreeNodeView[]> {
  const all: TreeNodeView[] = [];
  let after: string | undefined;
  do {
    const page = await readNodePage(viewer, { ...opts, after });
    all.push(...page.nodes);
    after = page.next ?? undefined;
  } while (after);
  return all;
}

export async function readOpenAsks(
  viewer: Channel,
  opts: { every?: boolean } = {},
): Promise<TreeAskView[]> {
  const query = db
    .select()
    .from(conversationAsks)
    .where(
      and(
        inArray(conversationAsks.state, ['reserved', 'sent']),
        inProjects(conversationAsks.projectId, viewer.scope),
        visibleIn(viewer, conversationAsks, projectWideAsk),
      ),
    )
    .orderBy(asc(conversationAsks.reservedAt));
  const rows = await (opts.every ? query : query.limit(TREE_LIMITS.listMax));
  return rows.map(askView);
}

export async function readEffectiveDecisions(
  viewer: Channel,
  cited: readonly string[] = [],
  opts: { every?: boolean } = {},
): Promise<TreeDecisionView[]> {
  const citing =
    cited.length === 0
      ? undefined
      : and(
          eq(conversationDecisions.conversationId, viewer.id),
          sql`${conversationDecisions.evidence} && ARRAY[${sql.join(
            cited.map((m) => sql`${m}::uuid`),
            sql`, `,
          )}]::uuid[]`,
        );
  const query = db
    .select()
    .from(conversationDecisions)
    .where(
      and(
        eq(conversationDecisions.state, 'effective'),
        or(
          and(
            inProjects(conversationDecisions.projectId, viewer.scope),
            visibleIn(viewer, conversationDecisions, projectWideDecision),
          ),
          citing,
        ),
      ),
    )
    .orderBy(asc(conversationDecisions.createdAt));
  const rows = await (opts.every ? query : query.limit(TREE_LIMITS.listMax));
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
    limit: TREE_LIMITS.listMax,
    capped: rows.length >= TREE_LIMITS.listMax,
  };
}

export function roomStanding(
  viewer: Channel,
  cited?: readonly string[],
): Promise<readonly [TreeAskView[], TreeDecisionView[]]> {
  return Promise.all([
    readOpenAsks(viewer, { every: true }),
    readEffectiveDecisions(viewer, cited, { every: true }),
  ]);
}

export async function readBranch(
  viewer: Channel,
  by: { message: string } | { node: string },
  opts: {
    archived?: 'include' | undefined;
    cited?: readonly string[];
    standing?: Promise<readonly [TreeAskView[], TreeDecisionView[]]>;
  } = {},
): Promise<TreeOutcome<TreeBranchView>> {
  let message: { id: string; seq: number; content: string } | null = null;
  let nodeId: string | null = null;
  if ('message' in by) {
    const [row] = await db
      .select({
        id: conversationMessages.id,
        seq: conversationMessages.seq,
        content: conversationMessages.content,
      })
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
        and(
          eq(conversationNodes.id, by.node),
          inArray(conversationNodes.conversationId, [viewer.id, ...viewer.siblings]),
        ),
      )
      .limit(1);
    if (!row) {
      return refuse(
        'TREE_NODE_UNKNOWN',
        '/node',
        `${by.node} is no point of this room's tree or of another thread of its chat room: list its points with GET /api/conversations/${viewer.id}/tree/nodes`,
      );
    }
    nodeId = row.id;
  }
  const [asks, decisions] = await (opts.standing ?? roomStanding(viewer, opts.cited));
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
    .orderBy(asc(conversationNodes.createdAt));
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
      projectRefusalDetail(viewer.scope, q.project, viewer.placed),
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
        visibleIn(viewer, conversationDecisions, projectWideDecision),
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

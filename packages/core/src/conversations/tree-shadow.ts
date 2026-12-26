// The shadow reading of the receiver's tree (ISS-2041, REQ-143 BC-10): questions per case, repeated asks,
// reversed decisions and person-reversals of what the agent decided, over a project's rooms that hold a
// tree. It counts rows the doors wrote, writes nothing, posts to no room, replaces no notebook or case, and shows counts and ids, never wording.

import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentSessions } from '../db/schema.js';
import {
  conversationAsks,
  conversationDecisions,
  conversationNodes,
  conversationPlacements,
} from '../db/schema-conversation-tree.js';
import { conversations } from '../db/schema-conversations.js';

export const SHADOW_ROW_CAP = 20_000;

export interface TreeShadowReport {
  project: string;
  window: { since: string; until: string; days: number };
  truncated: boolean;
  rooms: { withTree: number; direct: number; group: number };
  sessions: { receiver: number; rooms: number; byStatus: Record<string, number> };
  cases: {
    roots: number;
    askedCases: number;
    asks: number;
    questionsPerAskedCase: { mean: number | null; max: number };
    questionsPerCase: number | null;
  };
  asks: {
    byState: Record<string, number>;
    reAskedAfterAnswer: number;
    reAskedAfterNoAnswer: number;
    overlappingOutstanding: number;
  };
  decisions: {
    recorded: number;
    effective: number;
    reversals: number;
    reversedByTheSamePerson: number;
    replacedByAnotherPerson: number;
    agentMade: number;
    personReversals: number;
    personReversalRate: number | null;
    personReversalsPerCase: { case: string; reversals: number }[];
    reversalRate: number | null;
  };
  placements: { total: number; reparents: number; reparentRate: number | null };
  notMeasured: string[];
}

const ratio = (n: number, d: number) => (d === 0 ? null : Math.round((n / d) * 1000) / 1000);

const NOT_MEASURED = [
  'asks refused TREE_ASK_OUTSTANDING: a refusal writes no row, so the repeats the kernel stopped are counted by the replay, not here',
];

export async function readTreeShadow(
  project: string,
  days: number,
  now = new Date(),
): Promise<TreeShadowReport> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const [sessions, nodes, asks, decisions, placements] = await Promise.all([
    receiverSessions(project, since),
    db
      .select({
        id: conversationNodes.id,
        parent: conversationNodes.parentId,
        room: conversationNodes.conversationId,
      })
      .from(conversationNodes)
      .where(and(eq(conversationNodes.projectId, project), gte(conversationNodes.createdAt, since)))
      .limit(SHADOW_ROW_CAP + 1),
    db
      .select()
      .from(conversationAsks)
      .where(and(eq(conversationAsks.projectId, project), gte(conversationAsks.reservedAt, since)))
      .orderBy(asc(conversationAsks.reservedAt))
      .limit(SHADOW_ROW_CAP + 1),
    db
      .select()
      .from(conversationDecisions)
      .where(
        and(
          eq(conversationDecisions.projectId, project),
          gte(conversationDecisions.createdAt, since),
        ),
      )
      .limit(SHADOW_ROW_CAP + 1),
    db
      .select({ act: conversationPlacements.act, room: conversationPlacements.conversationId })
      .from(conversationPlacements)
      .innerJoin(conversationNodes, eq(conversationNodes.id, conversationPlacements.nodeId))
      .where(
        and(eq(conversationNodes.projectId, project), gte(conversationPlacements.createdAt, since)),
      )
      .limit(SHADOW_ROW_CAP + 1),
  ]);
  const truncated = [nodes, asks, decisions, placements].some((r) => r.length > SHADOW_ROW_CAP);

  const rootOf = new Map<string, string>();
  const parents = new Map(nodes.map((n) => [n.id, n.parent]));
  const climb = (id: string): string => {
    const known = rootOf.get(id);
    if (known) return known;
    let at = id;
    const seen = new Set<string>();
    for (;;) {
      const up = parents.get(at);
      if (!up || !parents.has(up) || seen.has(up)) break;
      seen.add(at);
      at = up;
    }
    rootOf.set(id, at);
    return at;
  };
  const roots = nodes.filter((n) => !n.parent || !parents.has(n.parent)).length;

  const perCase = new Map<string, number>();
  const history = new Map<string, string[]>();
  let reAskedAfterAnswer = 0;
  let reAskedAfterNoAnswer = 0;
  let overlappingOutstanding = 0;
  const byState: Record<string, number> = {};
  for (const a of asks) {
    byState[a.state] = (byState[a.state] ?? 0) + 1;
    const key =
      a.nodeId && parents.has(a.nodeId)
        ? `node:${climb(a.nodeId)}`
        : `ask:${a.personKey}|${a.subjectKey}`;
    perCase.set(key, (perCase.get(key) ?? 0) + 1);
    const slot = `${a.personKey}|${a.subjectKey}`;
    const earlier = history.get(slot) ?? [];
    const last = earlier[earlier.length - 1];
    if (last === 'answered') reAskedAfterAnswer += 1;
    else if (last === 'withdrawn' || last === 'expired') reAskedAfterNoAnswer += 1;
    else if (last === 'reserved' || last === 'sent') overlappingOutstanding += 1;
    history.set(slot, [...earlier, a.state]);
  }
  const counts = [...perCase.values()];
  const askTotal = asks.length;

  const byId = new Map(decisions.map((d) => [d.id, d]));
  const superseded = decisions.filter((d) => d.state === 'superseded');
  const sameDecider = superseded.filter(
    (d) => d.supersededBy && byId.get(d.supersededBy)?.decidedByKey === d.decidedByKey,
  ).length;

  const agentMade = decisions.filter((d) => d.basis !== 'stated');
  const reversedCases = new Map<string, number>();
  let personReversals = 0;
  for (const d of agentMade) {
    if (d.state !== 'superseded' || !d.supersededBy) continue;
    if (byId.get(d.supersededBy)?.basis !== 'stated') continue;
    personReversals += 1;
    const key = d.nodeId && parents.has(d.nodeId) ? `node:${climb(d.nodeId)}` : `decision:${d.id}`;
    reversedCases.set(key, (reversedCases.get(key) ?? 0) + 1);
  }

  const rooms = await roomShapes(
    new Set([
      ...nodes.map((n) => n.room),
      ...asks.map((a) => a.conversationId),
      ...decisions.map((d) => d.conversationId),
      ...placements.map((p) => p.room),
    ]),
  );
  const reparents = placements.filter((p) => p.act === 'reparent').length;

  return {
    project,
    window: { since: since.toISOString(), until: now.toISOString(), days },
    truncated,
    rooms,
    sessions,
    cases: {
      roots,
      askedCases: counts.length,
      asks: askTotal,
      questionsPerAskedCase: {
        mean: counts.length ? Math.round((askTotal / counts.length) * 100) / 100 : null,
        max: counts.length ? Math.max(...counts) : 0,
      },
      questionsPerCase: ratio(askTotal, Math.max(roots, counts.length)),
    },
    asks: { byState, reAskedAfterAnswer, reAskedAfterNoAnswer, overlappingOutstanding },
    decisions: {
      recorded: decisions.length,
      effective: decisions.filter((d) => d.state === 'effective').length,
      reversals: superseded.length,
      reversedByTheSamePerson: sameDecider,
      replacedByAnotherPerson: superseded.length - sameDecider,
      agentMade: agentMade.length,
      personReversals,
      personReversalRate: ratio(personReversals, agentMade.length),
      personReversalsPerCase: [...reversedCases].map(([key, reversals]) => ({
        case: key,
        reversals,
      })),
      reversalRate: ratio(superseded.length, decisions.length),
    },
    placements: {
      total: placements.length,
      reparents,
      reparentRate: ratio(reparents, placements.length),
    },
    notMeasured: NOT_MEASURED,
  };
}

async function roomShapes(ids: Set<string>): Promise<TreeShadowReport['rooms']> {
  if (ids.size === 0) return { withTree: 0, direct: 0, group: 0 };
  const rows = await db
    .select({ shape: conversations.shape })
    .from(conversations)
    .where(inArray(conversations.id, [...ids]));
  return {
    withTree: rows.length,
    direct: rows.filter((r) => r.shape === 'direct').length,
    group: rows.filter((r) => r.shape === 'group').length,
  };
}

async function receiverSessions(
  project: string,
  since: Date,
): Promise<TreeShadowReport['sessions']> {
  const marker = sql`${agentSessions.metadata}->'conversationAgent'`;
  const rows = await db
    .select({
      status: agentSessions.status,
      room: sql<string>`${marker}->>'conversationId'`,
      n: sql<number>`count(*)::int`,
    })
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.projectId, project),
        sql`greatest(${agentSessions.createdAt}, ${agentSessions.updatedAt}, ${agentSessions.dispatchedAt}, ${agentSessions.startedAt}, ${agentSessions.lastHeartbeatAt}) >= ${since.toISOString()}`,
        sql`${marker}->'receiver' IS NOT NULL`,
      ),
    )
    .groupBy(agentSessions.status, sql`${marker}->>'conversationId'`);
  const byStatus: Record<string, number> = {};
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + r.n;
  return {
    receiver: rows.reduce((sum, r) => sum + r.n, 0),
    rooms: new Set(rows.map((r) => r.room)).size,
    byStatus,
  };
}

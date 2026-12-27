// The case measures (ISS-1536 phase 5, REQ-110), read from the case record and never written. A ROUND is
// a `wait` message made before the case's outcome: each hand of the case to another seat. An OUTCOME
// POST is a `resolve` message. An ESCALATION is a wait carrying options, the only wait on the owner
// (`rules.ts:CASE_ESCALATION_NEEDS_OPTIONS`); the owner's next message answers it, and its age runs from
// the escalation to that answer. A case resolves WITHOUT AN OWNER when its log holds no escalation and
// no owner message. Counts by UTC day of the resolve or the answer. No length is measured here.

import { and, asc, eq, gte, inArray, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { caseMessages, cases } from '../db/schema-cases.js';

export interface MeasuredMessage {
  seq: number;
  role: string;
  move: string;
  hasOptions: boolean;
  at: Date;
}

export interface CaseMeasureDay {
  day: string;
  resolved: number;
  rounds: number;
  outcomePosts: number;
  resolvedWithoutOwner: number;
  escalationsAnswered: number;
}

export interface CaseMeasures {
  resolved: number;
  rounds: number;
  outcomePosts: number;
  resolvedWithoutOwner: number;
  escalationsAnswered: number;
  escalationAgeMsTotal: number;
  escalationAgeMsMax: number | null;
  byDay: CaseMeasureDay[];
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const inWindow = (d: Date, since: Date, until: Date) => d >= since && d < until;

/** The measures of these logs (each in seq order) over `[since, until)`: pure over the record. */
export function caseMeasuresOf(
  logs: ReadonlyMap<string, readonly MeasuredMessage[]>,
  since: Date,
  until: Date,
): CaseMeasures {
  const days = new Map<string, CaseMeasureDay>();
  const day = (d: Date) => {
    const key = dayOf(d);
    const held = days.get(key) ?? {
      day: key,
      resolved: 0,
      rounds: 0,
      outcomePosts: 0,
      resolvedWithoutOwner: 0,
      escalationsAnswered: 0,
    };
    days.set(key, held);
    return held;
  };
  const m: CaseMeasures = {
    resolved: 0,
    rounds: 0,
    outcomePosts: 0,
    resolvedWithoutOwner: 0,
    escalationsAnswered: 0,
    escalationAgeMsTotal: 0,
    escalationAgeMsMax: null,
    byDay: [],
  };
  for (const log of logs.values()) {
    const outcomes = log.filter((x) => x.move === 'resolve');
    const closed = outcomes[0];
    if (closed && inWindow(closed.at, since, until)) {
      const rounds = log.filter((x) => x.move === 'wait' && x.seq < closed.seq).length;
      const withOwner = log.some((x) => x.role === 'owner' || (x.move === 'wait' && x.hasOptions));
      const d = day(closed.at);
      m.resolved += 1;
      m.rounds += rounds;
      m.outcomePosts += outcomes.length;
      d.resolved += 1;
      d.rounds += rounds;
      d.outcomePosts += outcomes.length;
      if (!withOwner) {
        m.resolvedWithoutOwner += 1;
        d.resolvedWithoutOwner += 1;
      }
    }
    for (const [i, ask] of log.entries()) {
      if (ask.move !== 'wait' || !ask.hasOptions) continue;
      // a wait withdrawn by its raiser was never answered, whatever the owner says later
      const answer = log
        .slice(i + 1)
        .find((x) => x.role === 'owner' || x.move === 'withdrawn');
      if (answer?.role !== 'owner' || !inWindow(answer.at, since, until)) continue;
      const age = Math.max(0, answer.at.getTime() - ask.at.getTime());
      m.escalationsAnswered += 1;
      m.escalationAgeMsTotal += age;
      m.escalationAgeMsMax = Math.max(m.escalationAgeMsMax ?? 0, age);
      day(answer.at).escalationsAnswered += 1;
    }
  }
  m.byDay = [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
  return m;
}

/** A project's measures over `[since, until)`: the cases resolved in it and those the owner answered in it. */
export async function caseMeasuresRead(
  projectId: string,
  since: Date,
  until: Date,
): Promise<CaseMeasures> {
  const resolved = db
    .select({ id: cases.id })
    .from(cases)
    .where(
      and(
        eq(cases.projectId, projectId),
        eq(cases.state, 'resolved'),
        gte(cases.resolvedAt, since),
        lt(cases.resolvedAt, until),
      ),
    );
  const answered = db
    .selectDistinct({ id: caseMessages.caseId })
    .from(caseMessages)
    .innerJoin(cases, eq(cases.id, caseMessages.caseId))
    .where(
      and(
        eq(cases.projectId, projectId),
        eq(caseMessages.authorRole, 'owner'),
        gte(caseMessages.createdAt, since),
        lt(caseMessages.createdAt, until),
      ),
    );
  const ids = [...new Set([...(await resolved), ...(await answered)].map((r) => r.id))];
  const logs = new Map<string, MeasuredMessage[]>();
  if (ids.length > 0) {
    const rows = await db
      .select({
        caseId: caseMessages.caseId,
        seq: caseMessages.seq,
        role: caseMessages.authorRole,
        move: caseMessages.move,
        options: caseMessages.options,
        at: caseMessages.createdAt,
      })
      .from(caseMessages)
      .where(inArray(caseMessages.caseId, ids))
      .orderBy(asc(caseMessages.caseId), asc(caseMessages.seq));
    for (const r of rows) {
      logs.set(r.caseId, [
        ...(logs.get(r.caseId) ?? []),
        { seq: r.seq, role: r.role, move: r.move, hasOptions: r.options !== null, at: r.at },
      ]);
    }
  }
  return caseMeasuresOf(logs, since, until);
}

// Two counts read from the case record (ISS-1540, REQ-117 BC-3): the questions each case asked, and the
// questions whose answer was already readable in the agent's sources. Pure over a case's log; the reader
// below hands it the log. No count here moves a case.
//
// A QUESTION is a `wait` message from a room agent, master or peer master whose body asks (carries a
// question mark): a wait is how a case asks a seat for an answer, and a `say` that merely states is not
// one. A question is READABLE when it names at least one key (an ISS/REQ/FB key, a release number, or a
// `file:symbol` anchor) and EVERY key it names already stands in a message earlier in the same case that
// is not itself a question, or in a knowledge entry of the project. A question naming no key is never
// counted readable: the count is a floor the owner can trust, not a guess at meaning.

import { and, asc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { caseMessages, cases } from '../db/schema-cases.js';
import { knowledgeEntries } from '../db/schema-knowledge.js';

export interface CaseLogMessage {
  seq: number;
  role: string;
  move: string;
  body: string;
  at: Date;
}

export interface CaseQuestionFacts {
  /** Questions asked per case in the window, only cases that asked any. */
  perCase: { caseId: string; questions: number }[];
  questions: number;
  /** Questions whose every named key was already readable. */
  readable: number;
  /** The ids of the cases with a readable question. */
  readableCases: string[];
}

const QUESTIONERS = new Set(['room_agent', 'master', 'peer_master']);
const KEY_PATTERN = /\b(?:ISS|REQ|FB)-\d+\b|\b\d+\.\d+\.\d+\b|[\w./-]+\.(?:ts|tsx|rs|md|json):\w+/g;

export const isQuestion = (m: CaseLogMessage): boolean =>
  m.move === 'wait' && QUESTIONERS.has(m.role) && m.body.includes('?');

export const keysOf = (text: string): string[] => [
  ...new Set((text.match(KEY_PATTERN) ?? []).map((k) => k.toLowerCase())),
];

/** The facts of one project's cases over `[since, until)`: logs keyed by case, and the keys knowledge holds. */
export function caseQuestionFactsOf(
  logs: ReadonlyMap<string, readonly CaseLogMessage[]>,
  since: Date,
  until: Date,
  inKnowledge: ReadonlySet<string>,
): CaseQuestionFacts {
  const perCase: CaseQuestionFacts['perCase'] = [];
  const readableCases: string[] = [];
  let readable = 0;
  for (const [caseId, log] of logs) {
    const asked = log.filter((m) => isQuestion(m) && m.at >= since && m.at < until);
    if (asked.length === 0) continue;
    perCase.push({ caseId, questions: asked.length });
    let any = false;
    for (const q of asked) {
      const keys = keysOf(q.body);
      if (keys.length === 0) continue;
      const earlier = log
        .filter((m) => m.seq < q.seq && !isQuestion(m))
        .map((m) => m.body.toLowerCase())
        .join('\n');
      if (keys.every((k) => earlier.includes(k) || inKnowledge.has(k))) {
        readable += 1;
        any = true;
      }
    }
    if (any) readableCases.push(caseId);
  }
  return {
    perCase: perCase.sort((a, b) => a.caseId.localeCompare(b.caseId)),
    questions: perCase.reduce((n, c) => n + c.questions, 0),
    readable,
    readableCases,
  };
}

/** The projects with a case message in the window. */
export async function projectsWithCases(since: Date, until: Date): Promise<string[]> {
  const rows = await db
    .selectDistinct({ projectId: cases.projectId })
    .from(caseMessages)
    .innerJoin(cases, eq(cases.id, caseMessages.caseId))
    .where(and(gte(caseMessages.createdAt, since), lt(caseMessages.createdAt, until)));
  return rows.map((r) => r.projectId);
}

/** A project's question counts over `[since, until)`, read from its case log. */
export async function readCaseQuestionFacts(
  projectId: string,
  since: Date,
  until: Date,
): Promise<CaseQuestionFacts> {
  const active = await db
    .selectDistinct({ id: caseMessages.caseId })
    .from(caseMessages)
    .innerJoin(cases, eq(cases.id, caseMessages.caseId))
    .where(
      and(
        eq(cases.projectId, projectId),
        eq(caseMessages.move, 'wait'),
        gte(caseMessages.createdAt, since),
        lt(caseMessages.createdAt, until),
      ),
    );
  if (active.length === 0) return caseQuestionFactsOf(new Map(), since, until, new Set());
  const rows = await db
    .select({
      caseId: caseMessages.caseId,
      seq: caseMessages.seq,
      role: caseMessages.authorRole,
      move: caseMessages.move,
      body: caseMessages.body,
      at: caseMessages.createdAt,
    })
    .from(caseMessages)
    .where(
      inArray(
        caseMessages.caseId,
        active.map((a) => a.id),
      ),
    )
    .orderBy(asc(caseMessages.caseId), asc(caseMessages.seq));
  const logs = new Map<string, CaseLogMessage[]>();
  for (const r of rows) logs.set(r.caseId, [...(logs.get(r.caseId) ?? []), r]);
  const keys = new Set<string>();
  for (const log of logs.values()) {
    for (const q of log)
      if (isQuestion(q) && q.at >= since && q.at < until)
        for (const k of keysOf(q.body)) keys.add(k);
  }
  const held = new Set<string>();
  for (const key of keys) {
    const [hit] = await db
      .select({ id: knowledgeEntries.id })
      .from(knowledgeEntries)
      .where(
        and(
          eq(knowledgeEntries.projectId, projectId),
          sql`(strpos(lower(${knowledgeEntries.body}), ${key}) > 0 or strpos(lower(${knowledgeEntries.title}), ${key}) > 0)`,
        ),
      )
      .limit(1);
    if (hit) held.add(key);
  }
  return caseQuestionFactsOf(logs, since, until, held);
}

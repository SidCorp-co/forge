// What the project's master reads of an open question before it asks or settles it (ISS-2228): facts
// only, never a post. Core once swept the open questions to the owner's room on a timer, raw and in
// the asker's language; the master now reads these beside each open question in its pass and writes
// to the room itself, in the room's language, through the room's bot. Nothing here speaks.

import { and, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions, type QuestionStep } from '../db/schema-questions.js';
import { supportActions } from '../db/schema-support.js';

export interface QuestionFacts {
  /** Hours since the question was asked. */
  ageHours: number;
  /** The id of an older open question of the project that carries the same words: asking both asks one thing twice. */
  duplicateOf: string | null;
  /** Who owes the decision, as the row says it: a person, the master or a peer agent, or a machine. */
  owedBy: 'person' | 'master_or_peer' | 'machine';
  /** Whether a person is named to decide it. */
  namedDecider: boolean;
  /** Whether it stands on an issue (a criterion or an internal note of that issue is no owner decision). */
  onIssue: boolean;
  /** Messages a member wrote in the thread it was put to since it was asked, or null where it was put to no thread: what they say is the master's to read, not core's to judge. */
  heardSince: number | null;
}

const OWED = { human: 'person', master_or_peer: 'master_or_peer', machine: 'machine' } as const;

/** The words a person reads, folded so the same question typed twice compares equal. */
export const foldedWords = (step: Pick<QuestionStep, 'prompt' | 'plain'> | undefined): string =>
  (step?.plain?.trim() || step?.prompt || '').toLowerCase().replace(/\s+/g, ' ').trim();

interface Candidate {
  id: string;
  createdAt: Date;
  words: string;
}

/** The older open question each id duplicates, among `candidates` (every open question of the project). */
export function duplicatesOf(candidates: readonly Candidate[]): Map<string, string> {
  const firstByWords = new Map<string, Candidate>();
  const dup = new Map<string, string>();
  const ordered = [...candidates].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );
  for (const c of ordered) {
    if (!c.words) continue;
    const first = firstByWords.get(c.words);
    if (first) dup.set(c.id, first.id);
    else firstByWords.set(c.words, c);
  }
  return dup;
}

/** Each open question of `ids` with its facts; a question no longer open carries none. */
export async function questionFactsOf(
  projectId: string,
  ids: readonly string[],
  now: Date = new Date(),
): Promise<Map<string, QuestionFacts>> {
  const out = new Map<string, QuestionFacts>();
  if (ids.length === 0) return out;
  const open = await db
    .select({
      id: agentQuestions.id,
      createdAt: agentQuestions.createdAt,
      blockerKind: agentQuestions.blockerKind,
      askedOf: agentQuestions.askedOfUserId,
      issueId: agentQuestions.issueId,
      tmid: agentQuestions.deciderThreadTmid,
      step: sql<QuestionStep | null>`${agentQuestions.steps} -> -1`,
    })
    .from(agentQuestions)
    .where(and(eq(agentQuestions.projectId, projectId), eq(agentQuestions.status, 'open')));
  const duplicates = duplicatesOf(
    open.map((q) => ({
      id: q.id,
      createdAt: q.createdAt,
      words: foldedWords(q.step ?? undefined),
    })),
  );
  const wanted = new Set(ids);
  for (const q of open) {
    if (!wanted.has(q.id)) continue;
    const heard = q.tmid
      ? ((
          await db
            .select({ n: sql<number>`count(*)::int` })
            .from(supportActions)
            .where(
              and(
                eq(supportActions.projectId, projectId),
                eq(supportActions.kind, 'message_in'),
                eq(supportActions.actorKind, 'member'),
                eq(supportActions.thread, q.tmid),
                gt(supportActions.createdAt, q.createdAt),
              ),
            )
        )[0]?.n ?? 0)
      : null;
    out.set(q.id, {
      ageHours: Math.max(0, Math.floor((now.getTime() - q.createdAt.getTime()) / 3_600_000)),
      duplicateOf: duplicates.get(q.id) ?? null,
      owedBy: OWED[q.blockerKind],
      namedDecider: q.askedOf !== null,
      onIssue: q.issueId !== null,
      heardSince: heard === null ? null : Number(heard),
    });
  }
  return out;
}

/** Each row with `facts`: null on a question that is not open. */
export async function withFacts<T extends { id: string; projectId: string; status: string }>(
  rows: T[],
): Promise<Array<T & { facts: QuestionFacts | null }>> {
  const project = rows.find((r) => r.status === 'open')?.projectId;
  const facts = project
    ? await questionFactsOf(
        project,
        rows.filter((r) => r.status === 'open').map((r) => r.id),
      )
    : new Map<string, QuestionFacts>();
  return rows.map((r) => ({ ...r, facts: facts.get(r.id) ?? null }));
}

import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions, type QuestionStep } from '../db/schema-questions.js';
import { supportActions, supportRooms } from '../db/schema-support.js';

/** The tool a master post naming an open question in `asks` is recorded under (ISS-2282 c35). */
export const QUESTION_ASKED_TOOL = 'question_asked';

/** When, where and by which message a master post put an open question to its person. */
export interface QuestionAsked {
  at: string;
  rid: string;
  thread: string;
  messageId: string;
  /** Whether a member wrote in that thread after the ask: a reply to read. */
  replied: boolean;
}

export interface QuestionFacts {
  ageHours: number;
  duplicateOf: string | null;
  owedBy: 'person' | 'master_or_peer' | 'machine';
  namedDecider: boolean;
  onIssue: boolean;
  heardSince: number | null;
  asked: QuestionAsked | null;
}

const OWED = { human: 'person', master_or_peer: 'master_or_peer', machine: 'machine' } as const;

export const foldedWords = (step: Pick<QuestionStep, 'prompt' | 'plain'> | undefined): string =>
  (step?.plain?.trim() || step?.prompt || '').toLowerCase().replace(/\s+/g, ' ').trim();

interface Candidate {
  id: string;
  createdAt: Date;
  words: string;
  /** The chat thread the question was put to the person in (`rid` and `tmid`), where it was: one matter asked twice there is one ask. */
  thread?: string | null;
}

export function duplicatesOf(candidates: readonly Candidate[]): Map<string, string> {
  const firstByWords = new Map<string, Candidate>();
  const firstByThread = new Map<string, Candidate>();
  const dup = new Map<string, string>();
  const ordered = [...candidates].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );
  for (const c of ordered) {
    const first =
      (c.words ? firstByWords.get(c.words) : undefined) ??
      (c.thread ? firstByThread.get(c.thread) : undefined);
    if (first) dup.set(c.id, first.id);
    else {
      if (c.words) firstByWords.set(c.words, c);
      if (c.thread) firstByThread.set(c.thread, c);
    }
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
      rid: agentQuestions.deciderThreadRid,
      step: sql<QuestionStep | null>`${agentQuestions.steps} -> -1`,
    })
    .from(agentQuestions)
    .where(and(eq(agentQuestions.projectId, projectId), eq(agentQuestions.status, 'open')));
  const duplicates = duplicatesOf(
    open.map((q) => ({
      id: q.id,
      createdAt: q.createdAt,
      words: foldedWords(q.step ?? undefined),
      thread: q.tmid ? `${q.rid ?? ''}\u0000${q.tmid}` : null,
    })),
  );
  const wanted = new Set(ids);
  const asked = await questionAsksOf(ids.filter((id) => open.some((q) => q.id === id)));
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
      asked: asked.get(q.id) ?? null,
    });
  }
  return out;
}

/** Whether `id` is a question a post of `projectId` may name in `asks`: open and its own. */
export async function askableQuestion(
  projectId: string,
  id: string,
): Promise<'open' | 'other_project' | 'not_open' | 'none'> {
  const [q] = await db
    .select({ projectId: agentQuestions.projectId, status: agentQuestions.status })
    .from(agentQuestions)
    .where(eq(agentQuestions.id, id))
    .limit(1);
  if (!q) return 'none';
  if (q.projectId !== projectId) return 'other_project';
  return q.status === 'open' ? 'open' : 'not_open';
}

/** The first ask on record of each question, by a master post naming it in `asks`. */
export async function questionAsksOf(
  questionIds: readonly string[],
): Promise<Map<string, QuestionAsked>> {
  const out = new Map<string, QuestionAsked>();
  if (questionIds.length === 0) return out;
  const marks = await db
    .select({
      of: sql<string>`${supportActions.input}->>'of'`,
      roomId: supportActions.roomId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      at: supportActions.createdAt,
      messageId: sql<string | null>`${supportActions.output}->>'messageId'`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.tool, QUESTION_ASKED_TOOL),
        inArray(sql`${supportActions.input}->>'of'`, [...questionIds]),
      ),
    )
    .orderBy(supportActions.createdAt);
  for (const m of marks) {
    if (out.has(m.of) || !m.messageId) continue;
    const [reply] = await db
      .select({ id: supportActions.id })
      .from(supportActions)
      .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
      .where(
        and(
          eq(supportRooms.rid, m.rid),
          eq(supportActions.thread, m.thread),
          eq(supportActions.kind, 'message_in'),
          eq(supportActions.actorKind, 'member'),
          gt(supportActions.createdAt, m.at),
        ),
      )
      .orderBy(desc(supportActions.createdAt))
      .limit(1);
    out.set(m.of, {
      at: m.at.toISOString(),
      rid: m.rid,
      thread: m.thread,
      messageId: m.messageId,
      replied: Boolean(reply),
    });
  }
  return out;
}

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

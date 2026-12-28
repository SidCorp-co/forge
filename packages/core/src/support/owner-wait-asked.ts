// ISS-2282 c47: an ask of a wait is on record in the owner's thread where a master post there names its question
// in `asks`, or the wait's record cites a master post there by its chat message id; any other cited id is no ask.

import { questionDecisionId } from '@forge/contracts/needs-you-decisions';
import { and, eq, inArray, notInArray, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { reasonedDecisionsOn } from '../issues/index.js';
import { citedChatIds } from '../lib/chat-ids.js';
import { questionAsksOf } from '../questions/index.js';
import { MASTER_POST, postProjectOf } from './thread-answer.js';

export interface OwnerAsked {
  at: string;
  messageId: string;
  replied: boolean;
}

const questionIdOf = (waitId: string): string | null => {
  const prefix = questionDecisionId('');
  return waitId.startsWith(prefix) ? (waitId.slice(prefix.length).split('#')[0] ?? null) : null;
};

interface WaitRecord {
  questions: string[];
  words: string[];
}

/** Each wait's record, every wait's questions, kin and issue decisions read once for them all. */
async function recordsOfWaits(
  waits: readonly { id: string; ask: string }[],
): Promise<WaitRecord[]> {
  const asked = waits.map((w) => questionIdOf(w.id));
  const questionIds = [...new Set(asked.filter((q): q is string => q !== null))];
  if (questionIds.length === 0) return waits.map((w) => ({ questions: [], words: [w.ask] }));
  const own = await db
    .select({ id: agentQuestions.id, issueId: agentQuestions.issueId })
    .from(agentQuestions)
    .where(inArray(agentQuestions.id, questionIds));
  const issueOf = new Map(own.map((q) => [q.id, q.issueId]));
  const issueIds = [...new Set(own.flatMap((q) => (q.issueId ? [q.issueId] : [])))];
  const [kin, decisions] = await Promise.all([
    db
      .select({
        id: agentQuestions.id,
        issueId: agentQuestions.issueId,
        status: agentQuestions.status,
        steps: agentQuestions.steps,
      })
      .from(agentQuestions)
      .where(
        or(
          inArray(agentQuestions.id, [...issueOf.keys()]),
          issueIds.length > 0
            ? and(
                inArray(agentQuestions.issueId, issueIds),
                notInArray(agentQuestions.status, ['open', 'answered']),
              )
            : undefined,
        ),
      ),
    reasonedDecisionsOn(issueIds),
  ]);
  return waits.map((w, i) => {
    const words = [w.ask];
    const questionId = asked[i];
    if (!questionId) return { questions: [], words };
    if (!issueOf.has(questionId)) return { questions: [questionId], words };
    const issueId = issueOf.get(questionId) ?? null;
    const mine = kin.filter(
      (k) =>
        k.id === questionId ||
        (issueId !== null && k.issueId === issueId && !['open', 'answered'].includes(k.status)),
    );
    for (const k of mine)
      for (const step of k.steps ?? []) words.push(step.prompt ?? '', step.plain ?? '');
    if (issueId)
      for (const d of decisions)
        if (d.issueId === issueId) words.push(d.decision ?? '', d.why, d.condition ?? '');
    return { questions: [...new Set([questionId, ...mine.map((k) => k.id)])], words };
  });
}

/**
 * The newest member message of each thread, in microseconds since the epoch, one statement for every
 * thread asked: compared whole, as the database compares it, so no millisecond rounding answers it.
 */
async function lastMemberMessages(
  threads: readonly { rid: string; thread: string }[],
): Promise<Map<string, bigint>> {
  if (threads.length === 0) return new Map();
  const rows = await db
    .select({
      rid: supportRooms.rid,
      thread: supportActions.thread,
      micros: sql<string>`(extract(epoch from max(${supportActions.createdAt})) * 1000000)::bigint::text`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        or(
          ...threads.map((t) =>
            and(eq(supportRooms.rid, t.rid), eq(supportActions.thread, t.thread)),
          ),
        ),
      ),
    )
    .groupBy(supportRooms.rid, supportActions.thread);
  return new Map(rows.map((r) => [threadKey(r), BigInt(r.micros)]));
}

const threadKey = (t: { rid: string; thread: string | null }) => `${t.rid}\u0000${t.thread ?? ''}`;

/** Whether each wait was asked in its thread, read for every wait at once: the owed read asks many. */
export async function ownerAskedOf(
  projectId: string,
  asks: readonly { wait: { id: string; ask: string }; at: { rid: string; thread: string } }[],
): Promise<(OwnerAsked | null)[]> {
  if (asks.length === 0) return [];
  const records = await recordsOfWaits(asks.map((a) => a.wait));
  const cited = records.map((r) => citedChatIds(r.words.join('\n')));
  const allCited = [...new Set(cited.flat())];
  const [named, posts] = await Promise.all([
    questionAsksOf([...new Set(records.flatMap((r) => r.questions))]),
    allCited.length === 0
      ? []
      : db
          .select({
            at: supportActions.createdAt,
            messageId: supportActions.externalId,
            rid: supportRooms.rid,
            thread: supportActions.thread,
          })
          .from(supportActions)
          .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
          .where(
            and(
              eq(supportActions.tool, MASTER_POST),
              inArray(supportActions.externalId, allCited),
              inArray(supportRooms.rid, [...new Set(asks.map((a) => a.at.rid))]),
              sql`${postProjectOf} = ${projectId}`,
            ),
          ),
  ]);
  const firsts = asks.map(({ at }, i) => {
    const found: { at: Date; messageId: string }[] = [];
    for (const q of records[i]?.questions ?? []) {
      const asked = named.get(q);
      if (asked && asked.rid === at.rid && asked.thread === at.thread)
        found.push({ at: new Date(asked.at), messageId: asked.messageId });
    }
    const mine = new Set(cited[i]);
    for (const p of posts)
      if (p.messageId && mine.has(p.messageId) && p.rid === at.rid && p.thread === at.thread)
        found.push({ at: p.at, messageId: p.messageId });
    return found.sort((a, b) => a.at.getTime() - b.at.getTime())[0] ?? null;
  });
  const last = await lastMemberMessages(asks.filter((_, i) => firsts[i]).map((a) => a.at));
  return firsts.map((first, i) => {
    if (!first) return null;
    const { at } = asks[i] as (typeof asks)[number];
    return {
      at: first.at.toISOString(),
      messageId: first.messageId,
      replied: (last.get(threadKey(at)) ?? -1n) > BigInt(first.at.getTime()) * 1000n,
    };
  });
}

export async function ownerAskedIn(
  projectId: string,
  wait: { id: string; ask: string },
  at: { rid: string; thread: string },
): Promise<OwnerAsked | null> {
  return (await ownerAskedOf(projectId, [{ wait, at }]))[0] ?? null;
}

// A person's wait the master has put a question about (ISS-1985 criterion 4): the owed line lists a waiting
// message or carried note until a post answers ITS thread, and a master's question to the person is posted
// in another thread (a room's top level takes none, `master-post.ts:postAtTop`), so every pass saw the same
// item overdue and asked again. A post naming the owed item in `asks` records "asked at T, message M" on that
// item's thread; the owed line then shows it as asked and waiting, not NO STATUS LINE YET or OVERDUE, and
// lists it plainly until the person writes in the thread. Past `ASKED_NO_ANSWER_AFTER_MS` it reads "asked, no answer", is
// put ONCE to the project's owner (`escalateUnansweredAsks`) and is never listed as owed again, so nothing
// sends the master back to the person. Only an exact re-send of an ask held open is refused, by name.

import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { askableQuestion, QUESTION_ASKED_TOOL } from '../questions/index.js';
import { recordCaseEvent } from './case-events.js';
import { deliverWaiting } from './dispatch.js';
import { answeredSince, answerTo } from './master-voice-answered.js';
import {
  askedPersonOf,
  lastMemberIn,
  mentionedMemberIn,
  roomOwnerLabel,
} from './master-voice-asked-person.js';
import { ASK_BLOCK, askShapeIn, isQuestion, postShapeNote } from './reply-shape.js';
import { insertAction } from './store.js';
import { sharedThreadOf } from './technical-channel.js';
import { roomAuth, threadConversationOf } from './thread.js';
import { MASTER_POST } from './thread-answer.js';

/** The tool an ask record is written under. */
export const ASKED_TOOL = 'asked_waiting';

/** The tool the digest put to the owner is recorded under. */
export const UNANSWERED_ASKS_TOOL = 'unanswered_asks_escalation';

/** How long an ask waits before it reads "no answer" and is put once to the owner; it is never re-posted to the person. */
export const ASKED_NO_ANSWER_AFTER_MS = 4 * 60 * 60_000;

export interface AskedOf {
  /** ISO 8601 of the ask. */
  at: string;
  /** The chat message the ask went out as. */
  messageId: string | null;
  /** Milliseconds since the ask. */
  sinceMs: number;
  /** Set past `ASKED_NO_ANSWER_AFTER_MS`: it reads "no answer", and core puts it to the owner once. */
  noAnswer?: true;
}

/**
 * The refusal for an `asks` naming no waiting message of this project's master and no open question of
 * this project, else null. Checked before anything is posted, as `closes` is.
 */
export async function asksRefusal(
  projectId: string,
  asks: string,
): Promise<{ code: 'SUPPORT_ASKS_UNKNOWN' | 'SUPPORT_ASKS_OTHER_PROJECT'; detail: string } | null> {
  const [row] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.id, asks),
        eq(supportActions.kind, 'message_in'),
        sql`${supportActions.output}->'voiced'->'projects' @> to_jsonb(${projectId}::text)`,
      ),
    )
    .limit(1);
  if (row) return null;
  const question = await askableQuestion(projectId, asks);
  if (question === 'open') return null;
  if (question === 'other_project')
    return {
      code: 'SUPPORT_ASKS_OTHER_PROJECT',
      detail: `${asks} is another project's question: a post names in \`asks\` only an open question of its own project, or a waiting message its owed line listed. Nothing was posted.`,
    };
  return {
    code: 'SUPPORT_ASKS_UNKNOWN',
    detail:
      question === 'not_open'
        ? `${asks} is a question no longer open: an answered or voided question is not put again. Nothing was posted.`
        : `${asks} is no waiting message of this project's master and no question of this project: name the id its owed line or the open questions line listed as \`asks\`. Nothing was posted.`,
  };
}

/** A master post as its record holds it: where it went and when, for the ask it put. */
export interface AskingPost {
  roomId: string;
  thread: string;
  conversationId: string | null;
  createdAt: Date;
}

/**
 * The one fact that open question `questionId` was put by master post `messageId`, stamped at the post's
 * own time: written by a post naming it in `asks` and by the asks door for a post that named nothing
 * (`master-post-asks.ts`, ISS-2282 c49). Answers the record, or null where it already stood.
 */
export async function recordQuestionAskedBy(
  projectId: string,
  questionId: string,
  messageId: string,
  post: AskingPost,
): Promise<{ at: Date } | null> {
  const externalId = `question-asked:${questionId}:${messageId}`;
  const [held] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(eq(supportActions.externalId, externalId), eq(supportActions.tool, QUESTION_ASKED_TOOL)),
    )
    .limit(1);
  if (held) return null;
  const row = await insertAction({
    roomId: post.roomId,
    projectId,
    conversationId: post.conversationId,
    thread: post.thread,
    kind: 'routed',
    actorKind: 'core',
    tool: QUESTION_ASKED_TOOL,
    input: { of: questionId },
    output: { messageId },
    externalId,
    createdAt: post.createdAt,
  });
  return row ? { at: row.createdAt } : null;
}

async function recordQuestionAsked(
  projectId: string,
  questionId: string,
  messageId: string,
): Promise<void> {
  const [post] = await db
    .select({
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      conversationId: supportActions.conversationId,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .where(and(eq(supportActions.externalId, messageId), eq(supportActions.tool, MASTER_POST)))
    .limit(1);
  if (post) await recordQuestionAskedBy(projectId, questionId, messageId, post);
}

export async function isOwnThreadOf(asks: string, thread: string | undefined): Promise<boolean> {
  if (!thread) return false;
  const [row] = await db
    .select({ thread: supportActions.thread })
    .from(supportActions)
    .where(eq(supportActions.id, asks))
    .limit(1);
  return row?.thread === thread;
}

export async function askShapeNote(
  asks: string,
  text: string,
  thread: string | undefined,
): Promise<string | undefined> {
  if (await isOwnThreadOf(asks, thread)) return postShapeNote(text);
  const note = postShapeNote(text, askShapeIn(text));
  return note ? `${note} A question is sent as:\n${ASK_BLOCK}` : undefined;
}

/** An ask's words as compared for a re-send: case, spacing and a trailing stop do not make it another question. */
const normalized = (text: string) =>
  text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?\s]+$/u, '')
    .trim();

/**
 * Records, on the owed item's own thread, that the master asked the person at `messageId`. A post that went in
 * the waiting message's OWN thread is the answer to it, not an ask put elsewhere (ISS-1985 criterion 7): it
 * records nothing, and answers `own-thread` so the post's answer says why. The `asks` the master names is the
 * explicit act; core reads no words to decide what is a question.
 */
export async function recordAsked(
  projectId: string,
  asks: string,
  messageId: string | null,
  text: string,
  postedThread?: string,
  postedRid?: string,
): Promise<'recorded' | 'own-thread' | 'no-question' | 'unknown'> {
  const [row] = await db
    .select({
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      conversationId: supportActions.conversationId,
      rid: supportRooms.rid,
      actorKind: supportActions.actorKind,
      actorLabel: supportActions.actorLabel,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(eq(supportActions.id, asks))
    .limit(1);
  if (!row) return 'unknown';
  if (postedThread && postedThread === row.thread) return 'own-thread';
  if (!isQuestion(text)) return 'no-question';
  const to =
    (await mentionedMemberIn(row.roomId, text)) ||
    (row.actorKind === 'member' ? row.actorLabel?.trim() : null) ||
    (postedRid && postedThread ? await lastMemberIn(postedRid, postedThread) : null) ||
    (await roomOwnerLabel(row.roomId));
  await insertAction({
    roomId: row.roomId,
    projectId,
    conversationId: row.conversationId,
    thread: row.thread,
    kind: 'routed',
    actorKind: 'core',
    tool: ASKED_TOOL,
    input: {
      of: asks,
      text: normalized(text),
      ...(to ? { to } : {}),
      ...(postedThread ? { postedThread, postedRid: postedRid ?? row.rid } : {}),
    },
    output: { messageId },
  });
  return 'recorded';
}

/**
 * A delivered post that names a waiting message in `asks` is the record that it was asked (ISS-1985); answers the
 * note its answer carries where that recorded nothing, else undefined.
 */
export async function askedNote(
  projectId: string,
  input: { asks?: string | undefined; text: string },
  posted: { ok: boolean; value?: { messageId: string | null; thread?: string; rid?: string } },
): Promise<string | undefined> {
  if (!posted.ok || !posted.value || !input.asks) return undefined;
  if ((await askableQuestion(projectId, input.asks)) === 'open') {
    if (posted.value.messageId)
      await recordQuestionAsked(projectId, input.asks, posted.value.messageId);
    return undefined;
  }
  const kept = await recordAsked(
    projectId,
    input.asks,
    posted.value.messageId,
    input.text,
    posted.value.thread,
    posted.value.rid,
  );
  if (kept === 'no-question') return ASKS_NO_QUESTION_NOTE;
  return kept === 'own-thread' ? ASKS_OWN_THREAD_NOTE : undefined;
}

/** The plain note a post's answer carries where its `asks` recorded nothing because the post answered the thread itself. */
export const ASKS_OWN_THREAD_NOTE =
  "`asks` recorded nothing: this post went in the waiting message's own thread, which answers it, so it is no ask put elsewhere. Name `asks` only on a question you put to the person in another thread.";

export const ASKS_NO_QUESTION_NOTE =
  '`asks` recorded nothing: this post puts no question to the person (no question mark ending a sentence, no option block), so no ask is owed an answer and none is raised to the owner. Name `asks` only on a post that asks; the waiting message is still owed.';

/**
 * Which of the owed rows (`id`, its `rid`, `thread` and time) the master has asked the person about and the
 * person has not answered since, within the reminder time. A member's later message in the thread, on any
 * record of the chat room, ends the wait: it is the person's answer on the record.
 */
export async function askedOf(
  owed: readonly { id: string; rid: string; thread: string }[],
  now: Date = new Date(),
): Promise<Map<string, AskedOf>> {
  const out = new Map<string, AskedOf>();
  if (owed.length === 0) return out;
  const marks = await db
    .select({
      of: sql<string>`${supportActions.input}->>'of'`,
      projectId: supportActions.projectId,
      at: supportActions.createdAt,
      messageId: sql<string | null>`${supportActions.output}->>'messageId'`,
      postedThread: sql<string | null>`${supportActions.input}->>'postedThread'`,
      postedRid: sql<string | null>`${supportActions.input}->>'postedRid'`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.tool, ASKED_TOOL),
        inArray(
          sql`${supportActions.input}->>'of'`,
          owed.map((o) => o.id),
        ),
      ),
    )
    .orderBy(desc(supportActions.createdAt));
  const read = await Promise.all(
    owed.map(async (o) => {
      const mark = marks.find((m) => m.of === o.id);
      if (!mark) return null;
      if (await answeredSince({ ...mark, rid: o.rid, thread: o.thread })) return null;
      return { o, mark };
    }),
  );
  for (const r of read) {
    if (!r) continue;
    const sinceMs = Math.max(0, now.getTime() - r.mark.at.getTime());
    out.set(r.o.id, {
      at: r.mark.at.toISOString(),
      messageId: r.mark.messageId,
      sinceMs,
      ...(sinceMs >= ASKED_NO_ANSWER_AFTER_MS ? { noAnswer: true as const } : {}),
    });
  }
  return out;
}

/**
 * Refuses a post repeating an ask this project already put: open, or answered with the answer named
 * (ISS-2092 c2). Naming another waiting message in `asks` makes it a new question.
 */
export async function resendRefusal(
  projectId: string,
  text: string,
  asks: string | undefined,
  now: Date = new Date(),
): Promise<{ code: 'open' | 'answered'; detail: string } | null> {
  const marks = await db
    .select({
      id: supportActions.id,
      projectId: supportActions.projectId,
      of: sql<string>`${supportActions.input}->>'of'`,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      at: supportActions.createdAt,
      postedThread: sql<string | null>`${supportActions.input}->>'postedThread'`,
      postedRid: sql<string | null>`${supportActions.input}->>'postedRid'`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.tool, ASKED_TOOL),
        eq(supportActions.projectId, projectId),
        sql`${supportActions.input}->>'text' = ${normalized(text)}`,
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(20);
  let answered: string | null = null;
  for (const m of marks) {
    const answer = await answerTo(m);
    if (answer) {
      if (!asks || asks === m.of)
        answered ??= `these words are the ask ${m.id}, put at ${m.at.toISOString()} and answered: ${answer}. An answered ask is not asked again: read that answer and act on it; a different question is put in different words. Nothing was posted.`;
      continue;
    }
    const hours = Math.max(1, Math.round((now.getTime() - m.at.getTime()) / 3_600_000));
    return {
      code: 'open',
      detail: `these words are the ask ${m.of} already put to the person ${hours} h ago (${m.at.toISOString()}), still unanswered: the same question is not posted again. Wait for the answer on the record, or answer or mark the waiting message ${m.of} yourself; where it has waited too long core puts it to the owner once. Nothing was posted.`,
    };
  }
  return answered ? { code: 'answered', detail: answered } : null;
}

/** One unanswered ask as the record holds it: the words put to the person and the person's name. */
interface UnansweredAsk {
  rid: string;
  thread: string;
  text: string;
  /** Who the question was put to: the author of the waiting message the ask answers. */
  of: string;
  at: Date;
}

/**
 * The facts the owner's agent is handed for the asks of one project nobody answered. Each line quotes the
 * ask and names who it was put to, both read from the record (ISS-1985 criterion 8): the agent that raises
 * it cannot read the room, so a line without them would hand the owner a question about a question.
 */
function unansweredAsksNote(asks: readonly UnansweredAsk[], now: Date): string {
  const lines = asks.slice(0, 12).map((a) => {
    const hours = Math.round((now.getTime() - a.at.getTime()) / 3_600_000);
    return `- ${hours} h ago, asked of ${a.of} in room ${a.rid}, thread ${a.thread}: "${a.text.slice(0, 200)}"`;
  });
  return [
    `${asks.length} question(s) this project's master put to a person in a room got no answer on the record, and the master will not ask again.`,
    ...lines,
    'Tell the owner in this thread yourself, once, in your own words and the language he writes: quote the question and say who it was asked of (both are above; you cannot read the room, so never say you do not know), and ask whether anyone should chase it. Do not post to the person it was asked of.',
  ].join('\n');
}

/**
 * Puts each project's unanswered asks, past `ASKED_NO_ANSWER_AFTER_MS`, to the agent of its technical thread
 * ONCE, and marks each ask record `raised`. Idempotent: a marked ask is not selected again. Answers the
 * ask record ids raised.
 */
export async function escalateUnansweredAsks(now: Date = new Date()): Promise<string[]> {
  const waiting = alias(supportActions, 'waiting_message');
  const found = await db
    .select({
      id: supportActions.id,
      projectId: supportActions.projectId,
      of: sql<string | null>`${supportActions.input}->>'of'`,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      text: sql<string | null>`${supportActions.input}->>'text'`,
      to: sql<string | null>`${supportActions.input}->>'to'`,
      postedThread: sql<string | null>`${supportActions.input}->>'postedThread'`,
      postedRid: sql<string | null>`${supportActions.input}->>'postedRid'`,
      at: supportActions.createdAt,
      roomId: supportActions.roomId,
      ofKind: waiting.actorKind,
      ofLabel: waiting.actorLabel,
      raised: sql<unknown>`${supportActions.output}->'raised'`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .leftJoin(waiting, sql`${waiting.id}::text = ${supportActions.input}->>'of'`)
    .where(
      and(
        eq(supportActions.tool, ASKED_TOOL),
        or(
          isNull(sql`${supportActions.output}->'raised'`),
          sql`${supportActions.output}->'raised'->>'to' = 'none'`,
        ),
        lt(supportActions.createdAt, new Date(now.getTime() - ASKED_NO_ANSWER_AFTER_MS)),
      ),
    );
  const byProject = new Map<string, (UnansweredAsk & { id: string })[]>();
  const unreadable: string[] = [];
  for (const r of found) {
    if (await answeredSince(r)) continue;
    // where the record holds no words or no named person, nothing goes to the owner: he would be handed a
    // question about a question. The ask is marked so it is not picked again, and the gap is logged.
    const of = await askedPersonOf(r);
    const text = r.text?.trim();
    if (!of || !text) {
      if (!r.raised) unreadable.push(r.id);
      continue;
    }
    byProject.set(r.projectId, [
      ...(byProject.get(r.projectId) ?? []),
      { id: r.id, rid: r.rid, thread: r.thread, text, of, at: r.at },
    ]);
  }
  if (unreadable.length > 0) {
    logger.warn(
      { asks: unreadable },
      'support: unanswered asks hold no words or no named person on the record, so nothing was put to the owner',
    );
    await db
      .update(supportActions)
      .set({
        output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || ${JSON.stringify({ raised: { at: now.toISOString(), to: 'none', why: 'the record names no asked person or no words' } })}::jsonb`,
      })
      .where(inArray(supportActions.id, unreadable));
  }
  const raised: string[] = [];
  for (const [projectId, asks] of byProject) {
    try {
      const to = await sharedThreadOf(projectId, '/unansweredAsks');
      if (!to.ok || to.value.kind !== 'thread') continue; // stays unraised: the next sweep looks again
      const { room, thread } = to.value;
      const conversation = await threadConversationOf(
        room,
        (await roomAuth(room)).namespace,
        thread,
      );
      const ids = asks.map((a) => a.id).sort();
      const row = await recordCaseEvent({
        roomId: room.id,
        projectId: room.projectId,
        conversationId: conversation.id,
        thread,
        kind: 'message_in',
        actorKind: 'core',
        tool: UNANSWERED_ASKS_TOOL,
        input: {
          note: unansweredAsksNote(asks, now),
          asks: ids,
          ...(room.projectId === projectId ? {} : { for: projectId }),
        },
        externalId: `unanswered-asks:${projectId}:${ids.join(',')}`,
      });
      await db
        .update(supportActions)
        .set({
          output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || ${JSON.stringify({ raised: { at: now.toISOString(), to: 'owner' } })}::jsonb`,
        })
        .where(inArray(supportActions.id, ids));
      raised.push(...ids);
      if (row) await deliverWaiting(room.id);
    } catch (err) {
      logger.error({ err, projectId }, 'support: unanswered asks were not put to the owner');
    }
  }
  return raised;
}

/** One owed item of the room a post went to, as the post's answer lists it. */
export interface OwedInRoom {
  id: string;
  thread: string;
  asked: boolean;
  text: string;
}

/**
 * What a master's post answers back about the room's owed items (ISS-1985): each waiting item of the room it
 * posted in, and, where the post named none (`asks`) and went in none of their threads, a plain note saying
 * which it could be answering. Core refuses nothing here: the master reads it and acts as it judges.
 */
export function owedAfterPost(
  everyOwed: readonly { id: string; rid: string; thread: string; text: string; asked?: unknown }[],
  posted: { rid: string; thread?: string },
  asks: string | undefined,
): { owed: OwedInRoom[]; note?: string } {
  const owed = everyOwed
    .filter((m) => m.rid === posted.rid)
    .map((m) => ({
      id: m.id,
      thread: m.thread,
      asked: Boolean(m.asked),
      text: m.text.slice(0, 120),
    }));
  if (owed.length === 0) return { owed };
  if (asks || owed.some((o) => o.thread === posted.thread)) return { owed };
  const open = owed.filter((o) => !o.asked);
  const named = owed
    .map((o) => `${o.id} (thread ${o.thread}${o.asked ? ', already asked' : ''})`)
    .join('; ');
  return {
    owed,
    note: `This room holds ${owed.length} owed item(s): ${named}. This post answered none (it went in thread ${posted.thread}) and named none in \`asks\`${
      open.length > 0
        ? `: if it was the question for one of them, name that id in \`asks\` next time`
        : ''
    }. A question already asked is not posted again to the person, and it is still waiting on them: a post that says what is owed names it once, never that nothing waits on them.`,
  };
}

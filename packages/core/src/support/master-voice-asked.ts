// A person's wait the master has put a question about (ISS-1985 criterion 4): the owed line lists a waiting
// message or carried note until a post answers ITS thread, and a master's question to the person is posted
// in another thread (a room's top level takes none, `master-post.ts:postAtTop`), so every pass saw the same
// item overdue and asked again. A post naming the owed item in `asks` records "asked at T, message M" on that
// item's thread; the owed line then shows it as asked and waiting, not NO STATUS LINE YET or OVERDUE, and
// lists it plainly until the person writes in the thread. Past `ASKED_NO_ANSWER_AFTER_MS` it reads "asked, no answer", is
// put ONCE to the project's owner (`escalateUnansweredAsks`) and is never listed as owed again, so nothing
// sends the master back to the person. Only an exact re-send of an ask held open is refused, by name.

import { and, desc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { recordCaseEvent } from './case-events.js';
import { deliverWaiting } from './dispatch.js';
import { insertAction } from './store.js';
import { sharedThreadOf } from './technical-channel.js';
import { roomAuth, threadConversationOf } from './thread.js';

/** The tool an ask record is written under. */
export const ASKED_TOOL = 'asked_waiting';

/** The tool the digest put to the owner is recorded under. */
const UNANSWERED_ASKS_TOOL = 'unanswered_asks_escalation';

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
 * The refusal text for an `asks` naming no waiting message of this project's master, else null. Checked
 * before anything is posted, as `closes` is: the id is the one the owed line named.
 */
export async function asksRefusal(projectId: string, asks: string): Promise<string | null> {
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
  return row
    ? null
    : `${asks} is no waiting message of this project's master: name the id its owed line listed as \`asks\`. Nothing was posted.`;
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
): Promise<'recorded' | 'own-thread' | 'unknown'> {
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
  // who was asked, read from the record now: the waiting message's author, else (a note core wrote names
  // no one) the member who last wrote in the thread the ask went in. Where neither exists nothing is
  // guessed: the ask holds no person and is never raised to the owner (criterion 8).
  const to =
    (row.actorKind === 'member' ? row.actorLabel?.trim() : null) ||
    (postedRid && postedThread ? await lastMemberIn(postedRid, postedThread) : null);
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

/** The label of the member who last wrote in a thread of a chat room, else null. */
async function lastMemberIn(rid: string, thread: string): Promise<string | null> {
  const [last] = await db
    .select({ label: supportActions.actorLabel })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return last?.label?.trim() || null;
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
  const kept = await recordAsked(
    projectId,
    input.asks,
    posted.value.messageId,
    input.text,
    posted.value.thread,
    posted.value.rid,
  );
  return kept === 'own-thread' ? ASKS_OWN_THREAD_NOTE : undefined;
}

/** The plain note a post's answer carries where its `asks` recorded nothing because the post answered the thread itself. */
export const ASKS_OWN_THREAD_NOTE =
  "`asks` recorded nothing: this post went in the waiting message's own thread, which answers it, so it is no ask put elsewhere. Name `asks` only on a question you put to the person in another thread.";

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
  for (const o of owed) {
    const mark = marks.find((m) => m.of === o.id);
    if (!mark) continue;
    if (await repliedSince(o.rid, o.thread, mark.at)) continue;
    if (
      mark.postedThread &&
      (await repliedSince(mark.postedRid ?? o.rid, mark.postedThread, mark.at))
    )
      continue;
    const sinceMs = Math.max(0, now.getTime() - mark.at.getTime());
    out.set(o.id, {
      at: mark.at.toISOString(),
      messageId: mark.messageId,
      sinceMs,
      ...(sinceMs >= ASKED_NO_ANSWER_AFTER_MS ? { noAnswer: true as const } : {}),
    });
  }
  return out;
}

/** How long an ask whose waiting message is closed stays listed while nobody answers it. */
const OPEN_ASK_LISTED_FOR_MS = 7 * 24 * 3_600_000;

/** An ask still waiting on a person whose waiting message is no longer owed: a note closed beside it, a post that answered the thread. */
export interface OpenAskOutsideOwed {
  /** The waiting message the ask answers. */
  id: string;
  rid: string;
  thread: string;
  /** The ask's words, as recorded. */
  text: string;
  /** Who it was put to, else null. */
  to: string | null;
  asked: AskedOf;
}

/**
 * The asks of this project that the owed list does not carry because their waiting message is closed (a note
 * core wrote that a later check result closed, say) yet nobody has answered the person: still open, so the
 * brief lists them as waiting and a summary never says nothing waits on that person (ISS-1985 criteria 4, 6).
 */
export async function openAsksOutsideOwed(
  projectId: string,
  owedIds: readonly string[],
  now: Date = new Date(),
): Promise<OpenAskOutsideOwed[]> {
  const marks = await db
    .select({
      of: sql<string>`${supportActions.input}->>'of'`,
      text: sql<string | null>`${supportActions.input}->>'text'`,
      to: sql<string | null>`${supportActions.input}->>'to'`,
      postedThread: sql<string | null>`${supportActions.input}->>'postedThread'`,
      postedRid: sql<string | null>`${supportActions.input}->>'postedRid'`,
      at: supportActions.createdAt,
      messageId: sql<string | null>`${supportActions.output}->>'messageId'`,
      rid: supportRooms.rid,
      thread: supportActions.thread,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.tool, ASKED_TOOL),
        eq(supportActions.projectId, projectId),
        gt(supportActions.createdAt, new Date(now.getTime() - OPEN_ASK_LISTED_FOR_MS)),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(50);
  const out: OpenAskOutsideOwed[] = [];
  const seen = new Set<string>(owedIds);
  for (const m of marks) {
    if (seen.has(m.of)) continue;
    seen.add(m.of);
    if (await repliedSince(m.rid, m.thread, m.at)) continue;
    if (m.postedThread && (await repliedSince(m.postedRid ?? m.rid, m.postedThread, m.at)))
      continue;
    const sinceMs = Math.max(0, now.getTime() - m.at.getTime());
    out.push({
      id: m.of,
      rid: m.rid,
      thread: m.thread,
      text: m.text ?? '',
      to: m.to,
      asked: {
        at: m.at.toISOString(),
        messageId: m.messageId,
        sinceMs,
        ...(sinceMs >= ASKED_NO_ANSWER_AFTER_MS ? { noAnswer: true as const } : {}),
      },
    });
  }
  return out;
}

/** Whether a member wrote in the thread, on any record of its chat room, after `at`: the person's answer on the record. */
async function repliedSince(rid: string, thread: string, at: Date): Promise<boolean> {
  const [replied] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        gt(supportActions.createdAt, at),
      ),
    )
    .limit(1);
  return Boolean(replied);
}

/**
 * The refusal for a post whose words are exactly an ask this project holds open and unanswered: the same
 * question to the same person, posted again. State, not the master's way of working: it names the ask, when
 * it was asked and what is allowed. Null where no open ask holds these words.
 */
export async function resendRefusal(
  projectId: string,
  text: string,
  now: Date = new Date(),
): Promise<string | null> {
  const marks = await db
    .select({
      id: supportActions.id,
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
  for (const m of marks) {
    if (await repliedSince(m.rid, m.thread, m.at)) continue;
    if (m.postedThread && (await repliedSince(m.postedRid ?? m.rid, m.postedThread, m.at)))
      continue;
    const hours = Math.max(1, Math.round((now.getTime() - m.at.getTime()) / 3_600_000));
    return `these words are the ask ${m.of} already put to the person ${hours} h ago (${m.at.toISOString()}), still unanswered: the same question is not posted again. Wait for the answer on the record, or answer or mark the waiting message ${m.of} yourself; where it has waited too long core puts it to the owner once. Nothing was posted.`;
  }
  return null;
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
      rid: supportRooms.rid,
      thread: supportActions.thread,
      text: sql<string | null>`${supportActions.input}->>'text'`,
      to: sql<string | null>`${supportActions.input}->>'to'`,
      postedThread: sql<string | null>`${supportActions.input}->>'postedThread'`,
      postedRid: sql<string | null>`${supportActions.input}->>'postedRid'`,
      at: supportActions.createdAt,
      ofKind: waiting.actorKind,
      ofLabel: waiting.actorLabel,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .leftJoin(waiting, sql`${waiting.id}::text = ${supportActions.input}->>'of'`)
    .where(
      and(
        eq(supportActions.tool, ASKED_TOOL),
        isNull(sql`${supportActions.output}->'raised'`),
        lt(supportActions.createdAt, new Date(now.getTime() - ASKED_NO_ANSWER_AFTER_MS)),
      ),
    );
  const byProject = new Map<string, (UnansweredAsk & { id: string })[]>();
  const unreadable: string[] = [];
  for (const r of found) {
    if (await repliedSince(r.rid, r.thread, r.at)) continue;
    if (r.postedThread && (await repliedSince(r.postedRid ?? r.rid, r.postedThread, r.at)))
      continue;
    // where the record holds no words or no named person, nothing goes to the owner: he would be handed a
    // question about a question. The ask is marked so it is not picked again, and the gap is logged.
    const of = r.to?.trim() || (r.ofKind === 'member' ? r.ofLabel?.trim() : null);
    const text = r.text?.trim();
    if (!of || !text) {
      unreadable.push(r.id);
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

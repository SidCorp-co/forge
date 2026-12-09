// A support turn that fails on Forge's own side is tried again before anyone is told (ISS-977). A
// crash, a runner restart, a refused transcript batch, a dispatch that never reached the box, a
// provider error or a timeout each leaves the messages the turn took unanswered; Forge holds them,
// so they are given back to wait for the next turn, which takes them after a short back-off. Each
// try lands on the room's history with its cause. Only when the tries run out is
// the project's technical channel told, once (`last-resort.ts`, ISS-1531; the room's people are told
// nothing), and the messages stay queued all the same: they go with the room's next turn, or on the
// slow back-off below.
//
// Replaces the rule that a failed turn's messages stayed delivered and were never handed again,
// and the lost turn's one hand-on (ISS-850's `redelivered` marker), with one count for every cause.
//
// A held message has an age bound (ISS-1105): one that waited past `HELD_MESSAGE_MAX_AGE_MS` is
// dropped with a record on the room and its thread is never told. A failure is told once, to the
// technical channel, and only where a message within the bound still waits on an answer; it replaces
// the rule that told each waiting thread in a post of its own, which posted into 19 threads of
// 12-hour-old chatter at once in epod's sid-catalog.

import { logger } from '../lib/logger.js';
import { mentionsIn } from './channel.js';
import { dropWaitingBefore, giveBackFailed, toldFailedAnywhere } from './delivery.js';
import { deliverWaiting } from './dispatch.js';
import { tellRoomNotice } from './last-resort.js';
import { isCoreThread } from './rules.js';
import { threadHeldByAnother } from './shared-group.js';
import { type ActionRow, insertAction, type RoomRow } from './store.js';
import { TOP_LEVEL } from './thread.js';

/**
 * How long a member's message may wait for an answer before core stops holding it (ISS-1105): two
 * hours. Past it, an answer or a failed-turn line reads to the room as the assistant waking on an
 * old thread (epod's sid-catalog had 19 threads of room chatter held 12 hours behind a broken
 * session, each told at 04:13 local), and whoever asked has moved on or asked a person. Two hours
 * covers a box restart, a long turn and every retry above many times over, so a message a working
 * room would still answer is not dropped.
 */
export const HELD_MESSAGE_MAX_AGE_MS = 2 * 60 * 60_000;

const HELD_TOO_LONG = `it waited more than ${HELD_MESSAGE_MAX_AGE_MS / 3_600_000} hours with no turn answering it`;

/** Whether `m` waited past the bound. */
const heldTooLong = (m: Pick<ActionRow, 'createdAt'>, now: Date) =>
  now.getTime() - m.createdAt.getTime() > HELD_MESSAGE_MAX_AGE_MS;

/**
 * Drop each message `room` held past the bound, with one record on the room naming who wrote each,
 * when, and why; no turn takes it and its thread is never told. Answers how many were dropped.
 */
export async function dropHeldTooLong(room: RoomRow, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - HELD_MESSAGE_MAX_AGE_MS);
  const dropped = await dropWaitingBefore(room.id, cutoff, now, HELD_TOO_LONG);
  if (dropped.length === 0) return 0;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: TOP_LEVEL,
    kind: 'refused',
    actorKind: 'core',
    tool: 'held_too_long',
    output: {
      why: HELD_TOO_LONG,
      maxAgeMs: HELD_MESSAGE_MAX_AGE_MS,
      messages: dropped.map((m) => ({
        id: m.id,
        thread: m.thread,
        who: m.actorLabel ?? m.actorKey,
        at: m.createdAt.toISOString(),
      })),
    },
  });
  logger.warn(
    { roomId: room.id, dropped: dropped.length },
    'support: messages held past the age bound were dropped, and no thread was told',
  );
  return dropped.length;
}

/**
 * Whether a message the room handed its session waits on an answer: one in a member's thread that
 * names nobody but the bot. A message naming someone else is the room's own talk (REQ-77 BC-6),
 * and in a room answering mentions only the messages that name the bot or carry on its thread were
 * handed at all, so what is left is a mention or a question put to the assistant.
 */
export function waitsOnAnswer(m: Pick<ActionRow, 'thread' | 'input'>): boolean {
  if (m.thread === TOP_LEVEL || isCoreThread(m.thread)) return false;
  return !addressedElsewhere(m.input);
}

/** Names that reach everyone in the room, so they address no one else. */
const EVERYONE = new Set(['all', 'here']);

/**
 * Whether a recorded message is for someone other than this room's session (ISS-1678): the server
 * parsed a mention of someone but the bot (`addressed: 'others'`), it was kept as context only
 * (`context`), or its text names a person or agent the server did not parse (`@jarvis` where no such
 * user exists) and does not name the bot. A message that names the bot is `addressed: 'you'`.
 */
export function addressedElsewhere(input: unknown): boolean {
  const i = (input ?? {}) as { addressed?: unknown; context?: unknown; text?: unknown };
  if (i.context === true || i.addressed === 'others') return true;
  if (i.addressed === 'you' || typeof i.text !== 'string') return false;
  return mentionsIn(i.text).some((n) => !EVERYONE.has(n.toLowerCase()));
}

/**
 * Whether the room's session owes this message an answer (ISS-1678): it waits on one, and it names
 * the bot, or the room answers every message (`answers: every-message`). In a room answering only
 * mentions, a message naming nobody is the room's talk.
 */
export function owesAnswer(
  m: Pick<ActionRow, 'thread' | 'input'>,
  answers: 'every-message' | 'mentions',
): boolean {
  if (!waitsOnAnswer(m)) return false;
  return (
    answers === 'every-message' || (m.input as { addressed?: unknown } | null)?.addressed === 'you'
  );
}

/**
 * How many turns may take a message before its thread is told. The first retry covers a one-off
 * fault (the turn a restart raced, a refused transcript batch, a socket that dropped mid hand-over);
 * the second covers a box that is back within the 20 s after it. A third failure in a row is not a
 * one-off, and the person hears within about half a minute instead of waiting on silence.
 */
export const MAX_TRIES = 3;

/**
 * The back-off after each failed try: 5 s after the first, 20 s after the second, and, once the
 * tries ran out, 10 minutes between the slow re-offers that keep a held message moving while nothing
 * else in the room starts a turn.
 */
export const RETRY_DELAYS_MS: readonly number[] = [5_000, 20_000, 10 * 60_000];

/**
 * The turn that took `taken` ended without answering them, for `cause` on Forge's side. Each message
 * is given back with its try counted, each thread records the try and its cause, and a thread whose
 * message spent its last try is told, once per wait. `at`, where given, is the hand-over the
 * messages were claimed at: only those still read delivered then are counted.
 */
export async function retryOrTell(
  room: RoomRow,
  taken: readonly ActionRow[],
  cause: string,
  opts: { at?: Date; now?: Date; accountLimit?: boolean } = {},
): Promise<void> {
  const now = opts.now ?? new Date();
  const back = await giveBackFailed(
    taken.map((m) => m.id),
    cause,
    now,
    RETRY_DELAYS_MS,
    opts.at,
  );
  if (back.length === 0) return;
  const threads = new Map<string, typeof back>();
  for (const m of back) threads.set(m.thread, [...(threads.get(m.thread) ?? []), m]);
  for (const [thread, msgs] of threads) {
    const first = taken.find((m) => m.thread === thread);
    const tries = Math.max(...msgs.map((m) => m.tries));
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: first?.conversationId ?? null,
      thread,
      kind: 'refused',
      actorKind: 'core',
      tool: 'turn_retry',
      output: {
        cause,
        try: tries,
        of: MAX_TRIES,
        messages: msgs.map((m) => m.id),
        retryAt: msgs[0]?.retryAt ?? null,
      },
    });
  }
  const spent = new Set(back.filter((m) => m.tries >= MAX_TRIES).map((m) => m.id));
  await tellUnanswered(
    room,
    taken.filter((m) => spent.has(m.id)),
    `${MAX_TRIES} tries ran out; the last: ${cause}`,
    now,
    opts.accountLimit ?? false,
  );
  // the drain re-offers a room whose back-off ended; this wakes it on time without waiting a tick
  const soonest = Math.min(
    ...back.map((m) => RETRY_DELAYS_MS[Math.min(m.tries, RETRY_DELAYS_MS.length) - 1] ?? 0),
  );
  setTimeout(() => {
    void deliverWaiting(room.id).catch((err) =>
      logger.error({ err, roomId: room.id }, 'support: re-offering a failed turn failed'),
    );
  }, soonest).unref();
}

/**
 * Record each thread of `taken` as left without an answer, with `reason`, and tell the project's
 * technical channel once (ISS-1531, replacing ISS-1105's line in the room's report thread): one
 * notice, through core's last-resort path, where a message within the bound still waits on an
 * answer. The room's people are told nothing, in no thread and at no top level; the record says
 * whether the notice was sent and why not where it was not (no channel set up, already told).
 * A message held past the bound is not reported here (`dropHeldTooLong` records it), one some
 * failure was already reported for is not reported again, and a room told while it still waits is
 * not told twice. Where `accountLimit` is set, the failure is the provider's account-wide usage limit:
 * the room is told nothing here, and the record names why (`noticeWhy: 'account-limit'`).
 */
export async function tellUnanswered(
  room: RoomRow,
  taken: readonly ActionRow[],
  reason: string,
  now: Date = new Date(),
  accountLimit = false,
): Promise<void> {
  // once per message: this process's in-flight tellings (two tries racing) and any room's record of it
  const fresh = taken.filter((m) => !TELLING.has(m.id));
  for (const m of fresh) TELLING.add(m.id);
  try {
    await tellFresh(room, fresh, reason, now, accountLimit);
  } finally {
    for (const m of fresh) TELLING.delete(m.id);
  }
}

/** Messages whose failure is being told right now by this process. */
const TELLING = new Set<string>();

async function tellFresh(
  room: RoomRow,
  taken: readonly ActionRow[],
  reason: string,
  now: Date,
  accountLimit: boolean,
): Promise<void> {
  const told = await toldFailedAnywhere(room.id, taken);
  const left = taken.filter((m) => !told.has(m.id) && !heldTooLong(m, now));
  if (left.length === 0) return;
  // a thread another binding of a shared group holds is that session's to answer: this one posts no
  // failure line for it (ISS-1243)
  const held = new Set<string>();
  for (const thread of new Set(left.map((m) => m.thread))) {
    if (await threadHeldByAnother(room, thread)) held.add(thread);
  }
  const waiting = left.filter((m) => waitsOnAnswer(m) && !held.has(m.thread));
  // an account-wide provider limit is one event, told once in the shared channel by
  // `account-limit.ts` (ISS-1687): no project's technical thread is told it per room
  const said =
    waiting.length > 0 && !accountLimit
      ? await tellRoomNotice(room, 'turn_failed', `its assistant's turn failed (${reason})`)
      : null;
  const sent = said?.posted ? said : null;
  const threads = new Map(left.map((m) => [m.thread, m] as const));
  for (const [thread, first] of threads) {
    const messages = left.filter((m) => m.thread === thread);
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: first.conversationId,
      thread,
      kind: 'refused',
      actorKind: 'core',
      tool: 'turn_failed',
      output: {
        reason,
        messages: messages.map((m) => m.id),
        waitsOnAnswer: messages.some(waitsOnAnswer),
        // the thread is told nothing; the project's technical channel is, once, where this call sent it
        posted: false,
        noticeSent: Boolean(sent),
        noticeId: sent?.messageId ?? null,
        // why the notice was not sent, where it was not: told already, no channel set up (ISS-1531)
        noticeWhy: accountLimit ? 'account-limit' : said && !said.posted ? said.why : null,
      },
    });
  }
}

/** Why a completed turn's message is handed again: it ended with nothing said for it (ISS-1007). */
export const COMPLETED_UNANSWERED =
  "the session's turn completed with no reply, refusal or stated silence (support.silent) in its thread";

const triesOf = (m: Pick<ActionRow, 'output'>) =>
  Number((m.output as { tries?: unknown } | null)?.tries ?? 0);

/**
 * A master's facts handed to the session (`master-tell.ts`): handed once (ISS-1301). They tell the
 * session a fact; no person waits on them as a message, so a turn that completed with them ends its
 * hand-over, posted or not. Handed again, the same answer reached the room agent three times, each
 * saying answer the person now (FB-723).
 */
export function isMasterAnswer(m: Pick<ActionRow, 'actorKind' | 'input'>): boolean {
  const input = m.input as { tell?: unknown } | null;
  return m.actorKind === 'core' && typeof input?.tell === 'string';
}

/**
 * A turn that completed and left messages it was handed with nothing said for them (ISS-1007, ISS-764
 * a): a turn that exits in a second, or one declared done while its process still worked, read as
 * answered before, so the person waited with no failure and no retry recorded. Each is handed again,
 * as a failed turn's are, until its tries run out; then it is recorded on its thread as unanswered,
 * by name, and left: the session did run and chose to post nothing, so no room line says it broke,
 * and chatter is never re-offered for ever. A master's hand-over the turn took is never handed again
 * (ISS-1301); a turn that failed on Forge's side still gives it back, as every message (ISS-977).
 */
export async function retryOrRecordUnanswered(
  room: RoomRow,
  taken: readonly ActionRow[],
  now: Date = new Date(),
): Promise<void> {
  const owed = taken.filter((m) => waitsOnAnswer(m) && !isMasterAnswer(m));
  const again = owed.filter((m) => triesOf(m) + 1 < MAX_TRIES);
  const spent = owed.filter((m) => triesOf(m) + 1 >= MAX_TRIES);
  if (again.length > 0) await retryOrTell(room, again, COMPLETED_UNANSWERED, { now });
  const threads = new Map<string, ActionRow[]>();
  for (const m of spent) threads.set(m.thread, [...(threads.get(m.thread) ?? []), m]);
  for (const [thread, msgs] of threads) {
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: msgs[0]?.conversationId ?? null,
      thread,
      kind: 'refused',
      actorKind: 'core',
      tool: 'turn_unanswered',
      output: {
        cause: `${MAX_TRIES} turns took it and none answered: ${COMPLETED_UNANSWERED}`,
        messages: msgs.map((m) => m.id),
      },
    });
  }
  if (spent.length > 0) {
    logger.warn(
      { roomId: room.id, messages: spent.length },
      'support: messages a completed turn left unanswered ran out of tries; recorded unanswered',
    );
  }
}

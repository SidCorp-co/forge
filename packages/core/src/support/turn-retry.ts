// A turn that fails on Forge's side hands its messages back for a later turn; only when the tries run out is the technical channel told, once and only where the unanswered alarm did not tell it (ISS-2288 c173), and the room's people never.

import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { mentionsIn } from './channel.js';
import { dropWaitingBefore, giveBackFailed, toldFailedAnywhere } from './delivery.js';
import { deliverWaiting } from './dispatch.js';
import { tellRoomNotice } from './last-resort.js';
import { isCoreThread } from './rules.js';
import { type ActionRow, insertAction, type RoomRow, sessionRepliedInThread } from './store.js';
import { TOP_LEVEL } from './thread.js';

/** Past this age a held message is dropped: an answer then reads to the room as the assistant waking on an old thread. */
export const HELD_MESSAGE_MAX_AGE_MS = 2 * 60 * 60_000;

const HELD_TOO_LONG = `it waited more than ${HELD_MESSAGE_MAX_AGE_MS / 3_600_000} hours with no turn answering it`;

const heldTooLong = (m: Pick<ActionRow, 'createdAt'>, now: Date) =>
  now.getTime() - m.createdAt.getTime() > HELD_MESSAGE_MAX_AGE_MS;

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

export function waitsOnAnswer(m: Pick<ActionRow, 'thread' | 'input'>): boolean {
  if (m.thread === TOP_LEVEL || isCoreThread(m.thread)) return false;
  return !addressedElsewhere(m.input);
}

const EVERYONE = new Set(['all', 'here']);

export function addressedElsewhere(input: unknown): boolean {
  const i = (input ?? {}) as { addressed?: unknown; context?: unknown; text?: unknown };
  if (i.context === true || i.addressed === 'others') return true;
  if (i.addressed === 'you' || typeof i.text !== 'string') return false;
  return mentionsIn(i.text).some((n) => !EVERYONE.has(n.toLowerCase()));
}

export function owesAnswer(
  m: Pick<ActionRow, 'thread' | 'input'>,
  answers: 'every-message' | 'mentions',
): boolean {
  if (!waitsOnAnswer(m)) return false;
  return (
    answers === 'every-message' || (m.input as { addressed?: unknown } | null)?.addressed === 'you'
  );
}

interface ThreadMessage {
  at: Date;
  input: unknown;
}

// a message naming no one, in a thread opened to someone else where the session never replied, is their talk (ISS-1678)
export function inOthersThread(
  m: ThreadMessage,
  threadMessages: readonly ThreadMessage[],
  sessionReplied: boolean,
): boolean {
  if (sessionReplied || addressedElsewhere(m.input)) return false;
  if ((m.input as { addressed?: unknown } | null)?.addressed === 'you') return false;
  const first = [...threadMessages].sort((x, y) => x.at.getTime() - y.at.getTime())[0];
  return Boolean(first && first.at.getTime() < m.at.getTime() && addressedElsewhere(first.input));
}

export async function sessionOwes<T extends ThreadMessage & { thread: string }>(
  roomId: string,
  rows: readonly T[],
  answers: 'every-message' | 'mentions',
): Promise<T[]> {
  const threads = new Map<string, { messages: ThreadMessage[]; replied: boolean }>();
  const kept: T[] = [];
  for (const m of rows.filter((r) =>
    owesAnswer({ thread: r.thread, input: r.input as never }, answers),
  )) {
    let t = threads.get(m.thread);
    if (!t) {
      t = {
        messages: await memberMessagesOf(roomId, m.thread),
        replied: await sessionRepliedInThread(roomId, m.thread),
      };
      threads.set(m.thread, t);
    }
    if (!inOthersThread(m, t.messages, t.replied)) kept.push(m);
  }
  return kept;
}

const memberMessagesOf = (roomId: string, thread: string) =>
  db
    .select({ at: supportActions.createdAt, input: supportActions.input })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
      ),
    );

export const UNANSWERED_ALARM_TOOL = 'unanswered_alarm';

async function alarmedOf(roomId: string, messages: readonly ActionRow[]): Promise<Set<string>> {
  if (messages.length === 0) return new Set();
  const raised = await db
    .select({ id: supportActions.externalId })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.tool, UNANSWERED_ALARM_TOOL),
        inArray(
          supportActions.externalId,
          messages.map((m) => m.id),
        ),
      ),
    );
  return new Set(raised.map((r) => String(r.id)));
}

export const MAX_TRIES = 3;

export const RETRY_DELAYS_MS: readonly number[] = [5_000, 20_000, 10 * 60_000];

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
  const soonest = Math.min(
    ...back.map((m) => RETRY_DELAYS_MS[Math.min(m.tries, RETRY_DELAYS_MS.length) - 1] ?? 0),
  );
  setTimeout(() => {
    void deliverWaiting(room.id).catch((err) =>
      logger.error({ err, roomId: room.id }, 'support: re-offering a failed turn failed'),
    );
  }, soonest).unref();
}

export async function tellUnanswered(
  room: RoomRow,
  taken: readonly ActionRow[],
  reason: string,
  now: Date = new Date(),
  accountLimit = false,
): Promise<void> {
  const fresh = taken.filter((m) => !TELLING.has(m.id));
  for (const m of fresh) TELLING.add(m.id);
  try {
    await tellFresh(room, fresh, reason, now, accountLimit);
  } finally {
    for (const m of fresh) TELLING.delete(m.id);
  }
}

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
  const waiting = left.filter((m) => waitsOnAnswer(m));
  const alarmed = await alarmedOf(room.id, waiting);
  const untold = waiting.filter((m) => !alarmed.has(m.id));
  // an account-wide provider limit is one event, told once in the shared channel by `account-limit.ts`, never per room
  const said =
    untold.length > 0 && !accountLimit
      ? await tellRoomNotice(room, 'turn_failed', `its assistant's turn failed (${reason})`)
      : null;
  const sent = said?.posted ? said : null;
  const threads = new Map(left.map((m) => [m.thread, m] as const));
  for (const [thread, first] of threads) {
    const messages = left.filter((m) => m.thread === thread);
    const byAlarm =
      messages.some((m) => alarmed.has(m.id)) && !untold.some((m) => m.thread === thread);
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
        posted: false,
        noticeSent: Boolean(sent),
        noticeId: sent?.messageId ?? null,
        noticeWhy: accountLimit
          ? 'account-limit'
          : byAlarm
            ? 'alarmed'
            : said && !said.posted
              ? said.why
              : null,
      },
    });
  }
}

export const COMPLETED_UNANSWERED =
  "the session's turn completed with no reply, refusal or stated silence (support.silent) in its thread";

export function isMasterAnswer(m: Pick<ActionRow, 'actorKind' | 'input'>): boolean {
  const input = m.input as { tell?: unknown } | null;
  return m.actorKind === 'core' && typeof input?.tell === 'string';
}

/** A completed turn that left messages unanswered records them as such and does not hand them back: the keeper (`room-session-watch.ts`) puts them to the session. */
export async function recordUnanswered(
  room: RoomRow,
  taken: readonly ActionRow[],
): Promise<number> {
  const owed = taken.filter((m) => waitsOnAnswer(m) && !isMasterAnswer(m));
  const threads = new Map<string, ActionRow[]>();
  for (const m of owed) threads.set(m.thread, [...(threads.get(m.thread) ?? []), m]);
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
        cause: COMPLETED_UNANSWERED,
        messages: msgs.map((m) => m.id),
      },
    });
  }
  return owed.length;
}

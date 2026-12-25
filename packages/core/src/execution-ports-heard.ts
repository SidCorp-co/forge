// The messages heard in a room a master voices, as its owed read lists them (`masters/owed-room-asks.ts`); split out of
// `execution-ports-cases.ts`. The read is bounded: the owed line names only HEARD_LISTED_MAX of them, so only those are
// given their thread context, and it stops between round trips once the caller that asked for it is gone.

import type { RoomAskOwed } from './masters/index.js';
import { HEARD_LISTED_MAX } from './masters/owed-room-asks.js';
import {
  askedOf,
  OVERDUE_AFTER_MS,
  openAsksOutsideOwed,
  pushedContextOf,
  recordStatusDue,
  roomMessagesOwed,
  STATUS_DUE_AFTER_MS,
} from './support/index.js';

/** Each message heard in a voiced room, with the thread context pushed once per thread of the newest listed (ISS-1885, ISS-2207). */
export async function heardWithContext(projectId: string, signal?: AbortSignal) {
  const pushed = new Map<string, ReturnType<typeof pushedContextOf>>();
  const out: RoomAskOwed[] = [];
  const owed = await roomMessagesOwed(projectId, new Date(), signal);
  signal?.throwIfAborted();
  // the owed line names the newest of the waiting ones and counts the rest: only those are given their thread's context
  const listed = new Set(
    owed
      .filter((m) => !m.answeredBy)
      .sort((a, b) => a.sinceMs - b.sinceMs)
      .slice(0, HEARD_LISTED_MAX)
      .map((m) => m.id),
  );
  const askedOfOwed = await askedOf(owed.filter((m) => !m.answeredBy));
  signal?.throwIfAborted();
  // the wait past the status mark is a fact on the record, read by the room's latency bars
  await recordStatusDue(owed.filter((m) => !askedOfOwed.has(m.id) && !m.answeredBy));
  for (const m of owed) {
    signal?.throwIfAborted();
    const at = `${m.rid}\u0000${m.thread}`;
    if (listed.has(m.id) && !pushed.has(at)) {
      pushed.set(at, pushedContextOf(projectId, m.rid, m.thread));
    }
    const asked = askedOfOwed.get(m.id);
    const pushedHere = listed.has(m.id) ? await pushed.get(at) : undefined;
    out.push({
      id: m.id,
      rid: m.rid,
      thread: m.thread,
      question: m.text,
      sinceMs: m.sinceMs,
      heard: {
        author: m.author,
        messageId: m.messageId,
        edit: m.edit,
        ...(m.basis ? { basis: m.basis } : {}),
        ...(pushedHere ? { pushed: pushedHere } : {}),
        // asked and waiting on the person is neither: nothing is owed to the thread, and the master is not sent back to the person (ISS-1985)
        ...(asked ? { asked } : {}),
        ...(m.answeredBy ? { answeredBy: m.answeredBy } : {}),
        ...(m.claimedBy?.length ? { claimedBy: m.claimedBy } : {}),
        ...(!asked && !m.answeredBy && m.sinceMs >= STATUS_DUE_AFTER_MS
          ? { statusDue: true as const }
          : {}),
        ...(!asked && !m.answeredBy && m.sinceMs >= OVERDUE_AFTER_MS
          ? { overdue: true as const }
          : {}),
        ...(m.core ? { core: true as const } : {}),
      },
    });
  }
  signal?.throwIfAborted();
  for (const a of await openAsksOutsideOwed(
    projectId,
    owed.map((m) => m.id),
  )) {
    out.push({
      id: a.id,
      rid: a.rid,
      thread: a.thread,
      question: a.text,
      sinceMs: a.asked.sinceMs,
      heard: { author: a.to, messageId: a.asked.messageId, edit: false, asked: a.asked },
    });
  }
  return out;
}


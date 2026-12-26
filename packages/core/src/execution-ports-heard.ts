// The messages heard in a room a master voices, as its owed read lists them (`masters/owed-room-asks.ts`).

import type { RoomAskOwed } from './masters/index.js';
import { HEARD_LISTED_MAX } from './masters/index.js';
import {
  askedOf,
  OVERDUE_AFTER_MS,
  openAsksOutsideOwed,
  pushedContextOf,
  recordStatusDue,
  roomMessagesOwed,
  STATUS_DUE_AFTER_MS,
} from './support/index.js';

export async function heardWithContext(projectId: string, signal?: AbortSignal) {
  const pushed = new Map<string, ReturnType<typeof pushedContextOf>>();
  const out: RoomAskOwed[] = [];
  const owed = await roomMessagesOwed(projectId, new Date(), signal);
  signal?.throwIfAborted();
  const listed = new Set(
    owed
      .filter((m) => !m.answeredBy)
      .sort((a, b) => a.sinceMs - b.sinceMs)
      .slice(0, HEARD_LISTED_MAX)
      .map((m) => m.id),
  );
  const askedOfOwed = await askedOf(owed.filter((m) => !m.answeredBy));
  signal?.throwIfAborted();
  await recordStatusDue(owed.filter((m) => !askedOfOwed.has(m.id) && !m.answeredBy));
  // each listed thread's context is asked side by side: awaited as each was first met, ten threads
  // read one after another (ISS-2304)
  for (const m of owed) {
    const at = `${m.rid}\u0000${m.thread}`;
    if (listed.has(m.id) && !pushed.has(at)) {
      const read = pushedContextOf(projectId, m.rid, m.thread);
      // awaited in the loop below, where its failure is thrown; never an unhandled rejection meanwhile
      read.catch(() => undefined);
      pushed.set(at, read);
    }
  }
  for (const m of owed) {
    signal?.throwIfAborted();
    const at = `${m.rid}\u0000${m.thread}`;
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

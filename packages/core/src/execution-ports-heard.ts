// The messages heard in a room a master voices, as its owed read lists them (`masters/owed-room-asks.ts`).

import type { RoomAskOwed } from './masters/index.js';
import { HEARD_LISTED_MAX } from './masters/index.js';
import {
  askedOf,
  OVERDUE_AFTER_MS,
  openAsksOutsideOwed,
  pushedAt,
  pushedContextsOf,
  recordStatusDue,
  roomMessagesOwed,
  STATUS_DUE_AFTER_MS,
} from './support/index.js';

export async function heardWithContext(projectId: string, signal?: AbortSignal) {
  const out: RoomAskOwed[] = [];
  const owed = await roomMessagesOwed(projectId, new Date(), signal);
  signal?.throwIfAborted();
  const listed = new Set(
    owed
      .filter((m) => !m.answeredBy && !m.undeliverable)
      .sort((a, b) => a.sinceMs - b.sinceMs)
      .slice(0, HEARD_LISTED_MAX)
      .map((m) => m.id),
  );
  const outside = openAsksOutsideOwed(
    projectId,
    owed.map((m) => m.id),
  );
  outside.catch(() => undefined);
  const askedOfOwed = await askedOf(owed.filter((m) => !m.answeredBy && !m.undeliverable));
  signal?.throwIfAborted();
  await recordStatusDue(
    owed.filter((m) => !askedOfOwed.has(m.id) && !m.answeredBy && !m.undeliverable),
  );
  // every listed thread's context read once for all of them (ISS-2304)
  const pushed = pushedContextsOf(
    projectId,
    owed.filter((m) => listed.has(m.id)).map((m) => ({ rid: m.rid, thread: m.thread })),
  );
  pushed.catch(() => undefined);
  for (const m of owed) {
    signal?.throwIfAborted();
    const asked = askedOfOwed.get(m.id);
    const pushedHere = listed.has(m.id) ? (await pushed).get(pushedAt(m.rid, m.thread)) : undefined;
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
        ...(!asked && !m.answeredBy && !m.undeliverable && m.sinceMs >= STATUS_DUE_AFTER_MS
          ? { statusDue: true as const }
          : {}),
        ...(!asked && !m.answeredBy && !m.undeliverable && m.sinceMs >= OVERDUE_AFTER_MS
          ? { overdue: true as const }
          : {}),
        ...(m.undeliverable ? { undeliverable: m.undeliverable } : {}),
        ...(m.core ? { core: true as const } : {}),
      },
    });
  }
  signal?.throwIfAborted();
  for (const a of await outside) {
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

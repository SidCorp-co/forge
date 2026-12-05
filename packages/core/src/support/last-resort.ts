// What core says on its own about a support room (ISS-875, ISS-1105, ISS-1224, ISS-1531). Core speaks
// in a person's thread only to tell one past the room's per-minute cap (`rate_limited`), once per wait
// (`endLastResortWait` ends it when the session answers the thread, ISS-977). An error notice (the
// room's session is broken, a turn failed once core's retries ran out, no box runs the session) is
// never posted in a room its people read, whatever the thread (owner ruling 2026-12-03, ISS-1531):
// it goes to the project's technical channel where one is set up on Forge
// (`technical-channel.ts:configuredChannelOf`), once per wait of the room, claimed under the room's
// own venue and given back when a turn of the session completes (`endRoomLastResortWait`), and
// nowhere where none is: no direct message to the owner, no room, no report thread. A person in the
// room just waits, and the held messages are answered when the assistant is back.

import {
  claimLastResort,
  type LastResortPlace,
  rateLimitedLine,
  releaseLastResort,
} from '../conversations/index.js';
import { logger } from '../lib/logger.js';
import { isCoreThread, supportVenueId } from './rules.js';
import type { RoomRow } from './store.js';
import { configuredChannelOf, destinationOf, lineOf, postTo } from './technical-channel.js';
import { postInThread, roomAuth, TOP_LEVEL } from './thread.js';

/**
 * How long a member's message waits on a room with no box before the technical channel is told the
 * offline notice (ISS-1406, Forge-Feedback 2026-11-22: the line stood at 02:45 beside the answer of
 * 02:59). Three minutes, the sum of what a box coming back takes on core's own clocks: a box is read
 * gone only after `BOX_STALE_MS` (90 s, three missed beats), a cold session is warmed again after
 * `WARM_RETRY_MS` (60 s, `warm.ts`), and a warm turn answers in about 30 s (forge's room, p50 of 115
 * sends). A thread the room agent or a master answers within it is told nothing.
 */
export const OFFLINE_GRACE_MS = 3 * 60_000;

/** What a line came to: the message posted, or why nothing was. */
export type Told =
  | { posted: true; messageId: string | null; conversationId: string }
  | {
      posted: false;
      why: 'not-a-member-thread' | 'already-told' | 'post-failed' | 'no-channel';
    };

/**
 * Tell `thread` the rate-limit line, unless it is no member's thread or was told one already: the
 * one line core says in a person's thread, because the person is past the room's per-minute cap and
 * an agent will not answer them. The line names `who`, the account it is about (ISS-1601).
 */
export async function tellLastResort(
  room: RoomRow,
  thread: string,
  kind: 'rate_limited',
  who: string,
): Promise<Told> {
  if (thread === TOP_LEVEL || isCoreThread(thread)) {
    return { posted: false, why: 'not-a-member-thread' };
  }
  const place = await placeOf(room, thread);
  const line = await claimLastResort(place, kind, rateLimitedLine(who));
  if (!line) return { posted: false, why: 'already-told' };
  try {
    const posted = await postInThread({ room, thread, text: line });
    return { posted: true, messageId: posted.messageId, conversationId: posted.conversationId };
  } catch (err) {
    logger.error(
      { err, roomId: room.id, thread, kind },
      'support: a last-resort line could not be posted',
    );
    await releaseLastResort(place);
    return { posted: false, why: 'post-failed' };
  }
}

/** The thread as its chat server knows it, where its one last-resort line is claimed. */
async function placeOf(room: RoomRow, thread: string): Promise<LastResortPlace> {
  const { namespace } = await roomAuth(room);
  return { adapter: 'rocketchat', venue: supportVenueId(namespace, room.rid, thread) };
}

/**
 * The session answered in `thread`: the wait a last-resort line told it of is over, so a later
 * case tells it again rather than leaving it silent (ISS-977).
 */
export async function endLastResortWait(room: RoomRow, thread: string): Promise<void> {
  if (thread === TOP_LEVEL || isCoreThread(thread)) return;
  await releaseLastResort(await placeOf(room, thread));
}

/**
 * Tell the project's technical channel once that `room`'s session cannot answer (ISS-1531): `detail`
 * says what happened, and the line says the messages stay queued and nothing was posted in the room.
 * Told once while the room waits. Where the project has no channel set up, nothing is said anywhere
 * (`no-channel`) and the claim is kept, so the room's wait is read once; one that could not be
 * posted is given back, so the next case tries again.
 */
export async function tellRoomNotice(
  room: RoomRow,
  kind: 'offline' | 'turn_failed',
  detail: string,
): Promise<Told> {
  const place = await placeOf(room, TOP_LEVEL);
  const words = `Room ${room.rid}: ${detail}. Messages to it stay queued and are answered once it is back; nothing was posted in the room.`;
  const claimed = await claimLastResort(place, kind, words);
  if (!claimed) return { posted: false, why: 'already-told' };
  if (!(await configuredChannelOf(room.projectId))) return { posted: false, why: 'no-channel' };
  try {
    const to = await destinationOf(room, '/notice');
    if (!to.ok) {
      logger.error(
        { roomId: room.id, refusals: to.refusals },
        "support: the project's technical channel could not be reached, so the room's notice is not said",
      );
    } else {
      const text = await lineOf(room, to.value.kind, claimed);
      const out = await postTo(room, to.value, text);
      if (out.ok) {
        return { posted: true, messageId: out.value.messageId, conversationId: '' };
      }
    }
  } catch (err) {
    logger.error({ err, roomId: room.id }, "support: the room's notice could not be posted");
  }
  await releaseLastResort(place);
  return { posted: false, why: 'post-failed' };
}

/** A turn of the room's session completed: the room's wait is over, and a later break is told again. */
export async function endRoomLastResortWait(room: RoomRow): Promise<void> {
  await releaseLastResort(await placeOf(room, TOP_LEVEL));
}

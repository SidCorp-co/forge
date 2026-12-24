// What core says on its own about a support room (ISS-875, ISS-1105, ISS-1224, ISS-1531). Core says
// nothing in a person's thread: a member past the room's per-minute cap is read by the receiver, told the cap
// was hit (ISS-2112, `inbound.ts`). An error notice (the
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
  releaseLastResort,
} from '../conversations/index.js';
import { logger } from '../lib/logger.js';
import { handOwnerNotice } from './owner-notice.js';
import { isCoreThread, supportVenueId } from './rules.js';
import type { RoomRow } from './store.js';
import { configuredChannelOf } from './technical-channel.js';
import { roomAuth, TOP_LEVEL } from './thread.js';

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
 * Hand the project's technical channel agent, once, the facts that `room`'s session cannot answer
 * (ISS-1531): what happened, that the messages stay queued and that nothing was posted in the room.
 * Core writes no sentence of it (ISS-2228): the agent tells the channel in the readers' words.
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
  const claimed = await claimLastResort(place, kind, `${kind}: ${detail}`);
  if (!claimed) return { posted: false, why: 'already-told' };
  if (!(await configuredChannelOf(room.projectId))) return { posted: false, why: 'no-channel' };
  try {
    // facts for the channel agent, who writes the line in the reader's language; core composes no sentence (ISS-2228)
    const handed = await handOwnerNotice({
      projectId: room.projectId,
      kind: 'room-notice',
      key: `room-notice:${room.id}:${kind}:${place.venue}:${new Date().toISOString()}`,
      lines: [
        `room: ${room.rid}`,
        `what happened: ${kind === 'offline' ? 'no box runs the room session' : "the room session's turn failed after retries"}`,
        `detail: ${detail}`,
        "members' messages: kept queued, answered once the session is back",
        'posted in the room: nothing',
      ],
      ask: "The room above cannot answer its members now. Tell the project's technical channel once, in its readers' language and your own words, what happened and that nothing was posted in the room; finding null where the record shows the room answering again.",
    });
    if (handed) return { posted: true, messageId: null, conversationId: '' };
  } catch (err) {
    logger.error(
      { err, roomId: room.id },
      "support: the room's notice facts did not reach the channel agent",
    );
  }
  await releaseLastResort(place);
  return { posted: false, why: 'post-failed' };
}

/** A turn of the room's session completed: the room's wait is over, and a later break is told again. */
export async function endRoomLastResortWait(room: RoomRow): Promise<void> {
  await releaseLastResort(await placeOf(room, TOP_LEVEL));
}

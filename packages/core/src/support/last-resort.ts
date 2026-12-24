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
import { handOwnerNoticeOutcome } from './owner-notice.js';
import { isCoreThread, supportVenueId } from './rules.js';
import { insertAction, type RoomRow } from './store.js';
import { configuredChannelOf } from './technical-channel.js';
import { roomAuth, TOP_LEVEL } from './thread.js';

export const OFFLINE_GRACE_MS = 3 * 60_000;

/** The tool and code a room notice nobody could be told of is recorded under. */
export const ROOM_NOTICE_TOOL = 'room_notice';
export const NO_CHANNEL_CODE = 'NO_ROUTABLE_SESSION';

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
  if (!(await configuredChannelOf(room.projectId))) {
    // the room's wait is told nowhere, so the record says so, once per wait: the claim above holds the second
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: null,
      thread: TOP_LEVEL,
      kind: 'refused',
      actorKind: 'core',
      tool: ROOM_NOTICE_TOOL,
      output: { posted: false, notice: kind, code: NO_CHANNEL_CODE, detail },
    }).catch((err) =>
      logger.error({ err, roomId: room.id }, 'support: recording the unsaid room notice failed'),
    );
    return { posted: false, why: 'no-channel' };
  }
  try {
    // facts for the channel agent, who writes the line in the reader's language; core composes no sentence (ISS-2228)
    const handed = await handOwnerNoticeOutcome({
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
    if (handed.handed) return { posted: true, messageId: null, conversationId: '' };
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

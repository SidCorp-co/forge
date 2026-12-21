// What a room does when its session's turn ends (split from `dispatch.ts`, ISS-2014): a failed or
// cancelled turn gives back the messages it left unanswered, a completed one ends the back-offs and
// records what it left unanswered, and every end hands the room's waiting messages on (ISS-977,
// ISS-1007, ISS-1105, ISS-1687).

import { noRoomModelAnswers, pushProjectNow } from '../agent-sessions/index.js';
import { db } from '../db/client.js';
import { logger } from '../lib/logger.js';
import { endedOnUsageLimit, tellAccountLimit, tellAccountLimitLifted } from './account-limit.js';
import { endBackOff, unansweredOfLastTurn } from './delivery.js';
import { deliverWaiting } from './dispatch.js';
import { tellForgeDropped } from './forge-dropped.js';
import { settleInjects } from './inject.js';
import { endRoomLastResortWait } from './last-resort.js';
import { lastTurnOf } from './last-turn.js';
import { handLimitToBot } from './limit-handed.js';
import { raiseLoginFailure } from './login-failed.js';
import type { SessionRow } from './room-session.js';
import { agentMarkerOf } from './rooms.js';
import { roomById, roomsOfSession } from './store.js';
import { recordUnpostedTells } from './tell-outcome.js';
import { lastSessionAct } from './turn-acts.js';
import { recordUnanswered, retryOrTell } from './turn-retry.js';

/**
 * The bridge a support session's turn end fires: the room's waiting messages go next. A channel
 * agent's session answers every group of its binding, so each of them is handed on (REQ-77).
 */
export async function onSupportTurnEnded(row: SessionRow): Promise<void> {
  const marker = (row.metadata as Record<string, unknown> | null)?.supportRoom as
    | { roomId?: unknown }
    | undefined;
  if (typeof marker?.roomId !== 'string') return;
  const served = agentMarkerOf(row.metadata)
    ? (await roomsOfSession(row.id)).map((r) => r.id)
    : [marker.roomId];
  for (const roomId of served) {
    // a turn that ended asking for a login is told once, in the technical channel (ISS-1525)
    const asked = await roomById(roomId);
    if (asked) {
      await raiseLoginFailure(asked, row.id).catch((err) =>
        logger.error({ err, roomId }, 'support: a login failure could not be raised'),
      );
    }
    if (!COMPLETED.has(row.status)) await retryFailedTurn(roomId, row);
    else {
      // a completed turn also ends the box's provider usage limit, told once in the shared room
      // (ISS-1687)
      if (asked) {
        await tellAccountLimitLifted(asked, row).catch((err) =>
          logger.error({ err, roomId }, 'support: the usage limit lifting could not be told'),
        );
      }
      // a completed turn shows the fault cleared: what waited out a back-off goes with the next
      // turn, and a later break is told to the room again (ISS-1105)
      await endBackOff(roomId);
      await endRoomWait(roomId);
      // and what it left with nothing said is handed again, or recorded unanswered (ISS-1007)
      await retryUnansweredTurn(roomId, row);
      // a master's hand-over the turn read and posted nothing for is put on the record (ISS-1585)
      await recordUnpostedTells(roomId, row.updatedAt).catch((err) =>
        logger.error({ err, roomId }, 'support: an unposted hand-over could not be recorded'),
      );
    }
    // what the box refused to write into the turn now waits again, and goes with the rest
    await settleInjects(roomId);
    await deliverWaiting(roomId);
  }
  // the turn ended: the rooms it answered read quiet or waiting on the project's pages (REQ-15 BC-10)
  await pushProjectNow(db, row.projectId, 'rooms');
}

async function endRoomWait(roomId: string): Promise<void> {
  const room = await roomById(roomId);
  if (!room) return;
  await endRoomLastResortWait(room).catch((err) =>
    logger.error({ err, roomId }, "support: the room's last-resort wait could not be ended"),
  );
}

/**
 * A completed turn that took no act at all for the messages it was handed: they are recorded
 * unanswered (ISS-1007) and left to the room-session keeper, never handed again (ISS-1717). A turn that acted in its room chose what to answer.
 */
async function retryUnansweredTurn(roomId: string, row: SessionRow): Promise<void> {
  const room = await roomById(roomId);
  if (!room) return;
  // core restarted since the hand-over: what the turn did is unknown here, and nothing is retried
  const handedAt = lastTurnOf(room.id);
  if (!handedAt) return;
  // a turn that took any act chose what to answer (REQ-77 BC-6); one that took none exited, and its
  // messages read as answered with no failure and no retry (the 1-3 s exits of 2026-11-01)
  const acted = lastSessionAct(row.id);
  if (acted && acted >= handedAt) return;
  const taken = await unansweredOfLastTurn(room.id, handedAt, row.updatedAt);
  await recordUnanswered(room, taken);
}

/** The ends of a turn that finished it; every other end left its messages unanswered. */
export const COMPLETED = new Set<string>(['completed', 'completed_via_recovery']);

/**
 * A turn that failed or was cancelled gives back each message it took and left unanswered, to be
 * tried again, naming the end as the try's cause (ISS-977); a warm-up that fails gives back only
 * what was written into it. Given `holding`, only where that message is one of them: a write the box
 * refused after the turn ended runs this before its own give-back (`inject.ts:settleInjects`).
 */
export async function retryFailedTurn(
  roomId: string,
  row: SessionRow,
  holding?: string,
): Promise<void> {
  const room = await roomById(roomId);
  if (!room) return;
  // a message handed to the next turn after this one ended is that turn's, not this one's
  const taken = await unansweredOfLastTurn(room.id, lastTurnOf(room.id), row.updatedAt);
  if (holding && !taken.some((m) => m.id === holding)) return;
  // the reason, never the detail: a detail can carry the turn's own prompt, members' words included
  const why = row.failureReason ? ` (${row.failureReason})` : '';
  const accountLimit = endedOnUsageLimit(row);
  // an account-wide provider limit is told once in the shared room, never in a project's thread (ISS-1687)
  if (accountLimit && taken.length > 0) {
    await tellAccountLimit(room, row).catch((err) =>
      logger.error({ err, roomId }, 'support: the usage limit could not be told'),
    );
  }
  // no model can answer: the room's bot is handed the fact, once per message, and says it itself (ISS-1766)
  if (accountLimit && taken.length > 0 && noRoomModelAnswers()) {
    await handLimitToBot(room, taken).catch((err) =>
      logger.error({ err, roomId }, 'support: the usage limit could not be handed to the bot'),
    );
  }
  if (taken.length > 0) {
    await tellForgeDropped(room, row).catch((err) =>
      logger.error({ err, roomId }, 'support: the dropped forge server could not be told'),
    );
  }
  await retryOrTell(
    room,
    taken,
    `the session's turn ended ${row.status} before it answered${why}`,
    {
      accountLimit,
    },
  );
}

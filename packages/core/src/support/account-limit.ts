// A provider's usage limit is one event, not one per room (ISS-1687, owner ruling 2026-12-08). The
// box's Claude account hit its 5-hour limit and every room whose turn failed told its own project's
// technical thread "its assistant's turn failed (provider_usage_limit)". An account-wide limit is
// told once in the shared operations room's top level (Forge-Communicate at SidCorp) when it starts
// and once when it lifts, and no project thread is told anything for it; a room failure of any other
// cause goes to its project's technical thread as before (`last-resort.ts:tellRoomNotice`).
//
// The event is keyed by the box the failed turn ran on (`agent_sessions.device_id`): the one account
// signed in on a box is what its limit counts against, and core holds no account identity beyond it.
// Rooms on another box that share the account tell their own box's event. The claim is a row of
// `conversation_last_resorts` (adapter `account-limit`, venue `device:<id>`, kind `turn_failed`,
// no migration): it is claimed before the post, so rooms failing at once post once, and it stands
// until a turn of that box completes. That next completed turn is the lift's signal, the simplest
// one core already sees (`dispatch.ts:onSupportTurnEnded`): the claim is deleted in one statement,
// so one caller alone tells the lift.
//
// The reset time is the provider's own: `agent_sessions.metadata.limitResetAt`, written from the
// error text where it printed one (`session-failure.ts:finalizeScheduleSessionFailure`). Where the
// provider printed none, the post says so and omits it; core never guesses a time.

import {
  claimLastResort,
  type LastResortPlace,
  releaseLastResort,
} from '../conversations/index.js';
import { FIXED_REPLY_CONSTANT } from '../integrations/rocketchat/index.js';
import { logger } from '../lib/logger.js';
import { sharedRoomOf } from './project-thread.js';
import type { SessionRow } from './room-session.js';
import type { RoomRow } from './store.js';
import { postTopLevel, scrubbedForRoom } from './thread.js';

/** The failure cause of a session that ended on the provider's account-wide usage limit. */
export const USAGE_LIMIT_CAUSE = 'provider_usage_limit';

/** What an account-limit line came to: posted, or why nothing was. */
export type LimitTold =
  | { posted: true; messageId: string | null }
  | { posted: false; why: 'already-told' | 'not-told' | 'no-channel' | 'post-failed' };

/** Whether `row` ended on the provider's usage limit, which no room's technical thread is told. */
export const endedOnUsageLimit = (row: Pick<SessionRow, 'failureReason'>): boolean =>
  row.failureReason === USAGE_LIMIT_CAUSE;

const placeOf = (row: Pick<SessionRow, 'deviceId'>): LastResortPlace => ({
  adapter: 'account-limit',
  venue: `device:${row.deviceId ?? 'none'}`,
});

/** The reset time the provider printed for `row`'s failure, or null where it printed none. */
export function printedResetOf(row: Pick<SessionRow, 'metadata'>): Date | null {
  const at = (row.metadata as { limitResetAt?: unknown } | null)?.limitResetAt;
  if (typeof at !== 'string') return null;
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The line that tells the limit started, naming the reset time or saying plainly why it is absent. */
export function limitStartedLine(reset: Date | null): string {
  const when = reset
    ? `The provider printed its reset time: ${reset.toISOString().slice(0, 16)}Z.`
    : 'The provider printed no reset time in its error, so this post omits it.';
  return `Provider usage limit reached: room assistants cannot answer on the limited model until it lifts (a second model answers where it is not limited). ${when} Messages to the rooms stay queued and are answered once it lifts. This is told once; no project thread is told it.`;
}

/** The line that tells the limit lifted. */
export const LIMIT_LIFTED_LINE =
  'Provider usage limit lifted: a room assistant turn completed again, and queued messages are being answered.';

async function postInSharedRoom(
  room: RoomRow,
  text: string,
): Promise<
  { ok: true; messageId: string | null } | { ok: false; why: 'no-channel' | 'post-failed' }
> {
  const shared = await sharedRoomOf(room.projectId);
  if (!shared) return { ok: false, why: 'no-channel' };
  try {
    const safe = await scrubbedForRoom(shared, text);
    const posted = await postTopLevel({ room: shared, text: safe, proof: FIXED_REPLY_CONSTANT });
    return { ok: true, messageId: posted.messageId };
  } catch (err) {
    logger.error(
      { err, roomId: room.id },
      "support: the account's usage-limit line could not be posted in the shared room",
    );
    return { ok: false, why: 'post-failed' };
  }
}

/**
 * `row`, a room session's turn, ended on the provider's usage limit: tell the shared operations room
 * once for the box's account, and nobody else. Where the organization binds no shared room nothing is
 * said anywhere (`no-channel`) and the claim is kept, so the limit is read once; a post that failed
 * gives the claim back so the next failing room tries again.
 */
export async function tellAccountLimit(room: RoomRow, row: SessionRow): Promise<LimitTold> {
  const place = placeOf(row);
  const claimed = await claimLastResort(
    place,
    'turn_failed',
    limitStartedLine(printedResetOf(row)),
  );
  if (!claimed) return { posted: false, why: 'already-told' };
  const out = await postInSharedRoom(room, claimed);
  if (out.ok) return { posted: true, messageId: out.messageId };
  if (out.why === 'post-failed') await releaseLastResort(place);
  return { posted: false, why: out.why };
}

/**
 * A turn of `row`'s box completed: where that box's account was told limited, tell the shared room it
 * lifted, once. A completed turn on a box told nothing posts nothing (`not-told`).
 */
export async function tellAccountLimitLifted(room: RoomRow, row: SessionRow): Promise<LimitTold> {
  if (!(await releaseLastResort(placeOf(row)))) return { posted: false, why: 'not-told' };
  const out = await postInSharedRoom(room, LIMIT_LIFTED_LINE);
  return out.ok ? { posted: true, messageId: out.messageId } : { posted: false, why: out.why };
}

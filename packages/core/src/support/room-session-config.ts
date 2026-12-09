// Whether a room is voiced by one long-running room session (ISS-1678, REQ-121), and what its binding
// says of it. The binding's `roomSession` block names the projects the room serves and how long a
// message may stand unanswered; a room whose binding carries none is old Babo's, answered as every
// room was before. Read from the binding on every use, so a binding saved is the whole switch: no
// second record of which rooms are session rooms exists to drift from it.

import { ROOM_SESSION_DEFAULTS, type RoomSessionConfig } from '@forge/contracts/support';
import { findBindingWithConnectionById } from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import type { RoomRow } from './store.js';

/** A room session's declaration as the binding states it, defaults filled in. */
export interface RoomSessionTerms {
  projects: readonly string[];
  unansweredMinutes: number;
}

/** The terms of a binding's `roomSession` block, or null for a binding that carries none. */
export function roomSessionTermsOf(config: unknown): RoomSessionTerms | null {
  const block = (config as RocketChatBindingConfig | null)?.roomSession as
    | RoomSessionConfig
    | undefined;
  if (!block) return null;
  return {
    projects: block.projects,
    unansweredMinutes: block.unansweredMinutes ?? ROOM_SESSION_DEFAULTS.unansweredMinutes,
  };
}

/** The terms of `room`'s binding's `roomSession`, or null where the room is old Babo's. */
export async function roomSessionOf(
  room: Pick<RoomRow, 'bindingId'>,
): Promise<RoomSessionTerms | null> {
  const pair = await findBindingWithConnectionById(room.bindingId);
  if (!pair?.binding.active) return null;
  return roomSessionTermsOf(pair.binding.config);
}

/**
 * How long a message may stand unanswered in `room` before Forge restarts the session that holds it
 * (ISS-1678): the binding's `roomSession.unansweredMinutes`, and `ROOM_SESSION_DEFAULTS` where the
 * binding names no `roomSession`. A session is kept whoever voices the room: a room that is old Babo's
 * for its guards and scrub still has a session that can hang with a member's message unanswered, and
 * nothing else reads that. Null only where the room's binding is gone or off.
 */
export async function keptMinutesOf(room: Pick<RoomRow, 'bindingId'>): Promise<number | null> {
  const pair = await findBindingWithConnectionById(room.bindingId);
  if (!pair?.binding.active) return null;
  return (
    roomSessionTermsOf(pair.binding.config)?.unansweredMinutes ??
    ROOM_SESSION_DEFAULTS.unansweredMinutes
  );
}

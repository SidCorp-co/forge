// Whether a room is voiced by one long-running room session (ISS-1678, REQ-121), and what its binding
// says of it. The binding's `roomSession` block names the projects the room serves and how long a
// message may stand unanswered; a room whose binding carries none is old Babo's, answered as every
// room was before. Read from the binding on every use, so a binding saved is the whole switch: no
// second record of which rooms are session rooms exists to drift from it.

import { ROOM_SESSION_DEFAULTS, type RoomSessionConfig } from '@forge/contracts/support';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportRooms } from '../db/schema-support.js';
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

/** What is wrong with a pilot room's bindings (ISS-1710, ISS-1711): the code supports a session the running room has not adopted. */
export type PilotBindingGap =
  | { rid: string; gap: 'no_room_session'; say: string }
  | { rid: string; gap: 'more_than_one_room_session'; say: string }
  | { rid: string; gap: 'no_served_projects'; say: string };

/**
 * The gaps in a pilot room's bindings, from the bindings as saved (the authoritative source:
 * `roomSessionTermsOf` is the one reader the keeper and the guards use). A pilot room has exactly one
 * binding carrying a `roomSession`, and that block names the projects the room serves. A pure read:
 * `readPilotBindingGaps` supplies the bindings of the deployed rooms.
 */
export function pilotBindingGaps(
  rooms: ReadonlyArray<{ rid: string; bindings: ReadonlyArray<{ id: string; config: unknown }> }>,
): PilotBindingGap[] {
  const out: PilotBindingGap[] = [];
  for (const room of rooms) {
    const holders = room.bindings.filter((b) => roomSessionTermsOf(b.config) !== null);
    if (holders.length === 0) {
      out.push({
        rid: room.rid,
        gap: 'no_room_session',
        say: `room ${room.rid} is a pilot room but none of its ${room.bindings.length} binding(s) carries a roomSession block; save one with the projects it serves`,
      });
    } else if (holders.length > 1) {
      out.push({
        rid: room.rid,
        gap: 'more_than_one_room_session',
        say: `room ${room.rid} has ${holders.length} bindings carrying a roomSession (${holders.map((h) => h.id).join(', ')}); a pilot room has exactly one`,
      });
    }
    for (const h of holders) {
      if ((roomSessionTermsOf(h.config)?.projects.length ?? 0) === 0) {
        out.push({
          rid: room.rid,
          gap: 'no_served_projects',
          say: `binding ${h.id} of room ${room.rid} carries a roomSession that names no project it serves`,
        });
      }
    }
  }
  return out;
}

/** The pilot rooms' gaps as the deployed bindings stand: the live configuration path, never the code's support alone. */
export async function readPilotBindingGaps(rids: readonly string[]): Promise<PilotBindingGap[]> {
  const rooms: { rid: string; bindings: { id: string; config: unknown }[] }[] = [];
  for (const rid of rids) {
    const rows = await db.select().from(supportRooms).where(eq(supportRooms.rid, rid));
    const bindings: { id: string; config: unknown }[] = [];
    for (const id of new Set(rows.map((r) => r.bindingId))) {
      const pair = await findBindingWithConnectionById(id);
      if (pair?.binding.active) bindings.push({ id, config: pair.binding.config });
    }
    rooms.push({ rid, bindings });
  }
  return pilotBindingGaps(rooms);
}

// The per-person cap of a support room (ISS-1601, owner ruling 2026-12-05): thirty messages one
// account writes in the room within a minute, `messagesPerUserPerMinute`. A message counts at the
// time its writer wrote it (`store.ts:memberMessagesSince`), never at the time core took it in, so a
// room's backfilled history, taken in all at once when the room is bound, is no live burst. An owner,
// a project admin and a project's declared decider are never counted.

import type { SupportRoomConfig } from '@forge/contracts/support';
import { holdersOf } from '../permissions/index.js';
import { isDeclaredDecider } from './deciders.js';
import { grantsOf, isNamedOwner } from './grants.js';
import { limitsOf } from './rules.js';
import { memberMessagesSince, type RoomRow } from './store.js';
import type { SenderAccount } from './temporary-account.js';

/** The span the cap counts over. */
export const CAP_WINDOW_MS = 60_000;

/** The account a message came from, as the room knows it: its chat key and the name it writes under. */
export interface CapWriter {
  key: string;
  label: string | null;
}

/**
 * Whether the room's owner, a holder of project admin or a declared decider wrote it: the people the
 * cap is never counted against. A ruling that names any member (`*`) declares nobody in particular.
 */
export async function exemptFromCap(
  room: RoomRow,
  config: SupportRoomConfig,
  writer: CapWriter,
  account: SenderAccount,
): Promise<boolean> {
  if (isNamedOwner(grantsOf(config), writer.key)) return true;
  if (account.kind === 'forge') {
    const admins = (await holdersOf('project.admin', [room.projectId])).get(room.projectId) ?? [];
    if (admins.includes(account.userId)) return true;
  }
  return isDeclaredDecider(room.projectId, writer);
}

/**
 * Whether `writer` has already written the room's cap within the last minute and is not exempt, so
 * the message in hand is held and the writer told once. The count is by each message's own time.
 */
export async function capReached(
  room: RoomRow,
  config: SupportRoomConfig,
  writer: CapWriter,
  account: SenderAccount,
  now = new Date(),
): Promise<boolean> {
  const cap = limitsOf(config).messagesPerUserPerMinute;
  const since = new Date(now.getTime() - CAP_WINDOW_MS);
  if ((await memberMessagesSince(room.id, writer.key, since)) < cap) return false;
  return !(await exemptFromCap(room, config, writer, account));
}

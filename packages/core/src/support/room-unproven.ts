// A bound room still unproven (ISS-2373): read as such on the room and in its master's brief, with the
// one step that proves it, never silently taken for working.

import type { UnprovenRoomOwed } from '../masters/index.js';
import {
  listActiveBindingsForProjectProvider,
} from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import { proofOf } from './room-probe.js';
import { roomOfBinding } from './store.js';

/** The one step that proves a bound group, said where the room reads unproven. */
export const unprovenStep = (group: string): string =>
  `no message written in group ${group} has reached this project yet; the first message a member writes there proves it, and no test line is written where people read`;

/** The rooms of the project's voiced bindings that nothing has proven, a bound rid never heard from included. */
export async function unprovenRoomsOf(projectId: string): Promise<UnprovenRoomOwed[]> {
  const unproven: UnprovenRoomOwed[] = [];
  for (const { binding } of await listActiveBindingsForProjectProvider(projectId, 'rocketchat')) {
    const config = (binding.config ?? {}) as RocketChatBindingConfig;
    if (!config.masterVoice) continue;
    for (const rid of config.rids ?? []) {
      const room = await roomOfBinding(binding.id, rid);
      if (!room || !(await proofOf(room))) unproven.push({ rid, bindingId: binding.id });
    }
  }
  return unproven;
}

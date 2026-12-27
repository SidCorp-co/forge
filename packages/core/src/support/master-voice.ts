// A binding that carries `masterVoice` has its rooms voiced by its project's master (ISS-1885, REQ-128):
// no room session runs for them, the bot-to-master relay is closed for them, and core does only what
// a message needs to reach a master: record it durably, dedupe it, and wake the masters of the projects
// the binding names. It names no owner and checks no act: who speaks first is the masters' convention
// (the guide's order), and the master is trusted with what it posts.
// The switch is the binding's, read from its config on every use, so a binding saved is the whole switch
// and one binding's rooms convert together.

import type { MasterVoiceConfig } from '@forge/contracts/support';
import { heldBindingWithConnection, listActiveBindingsForProvider } from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import { emitEvent } from '../outbox/index.js';
import { orgSiblingProjects } from '../projects/index.js';
import { no, type Outcome } from './outcome.js';
import { homeOnly } from './room-home.js';
import type { RoomRow } from './store.js';
import { scrubbedForRoom } from './thread.js';

/** The terms of a binding config's `masterVoice` block, or null for a binding that carries none. */
export function masterVoiceTermsOf(config: unknown): MasterVoiceConfig | null {
  return (config as RocketChatBindingConfig | null)?.masterVoice ?? null;
}

/** The terms of `room`'s binding's `masterVoice`, or null where the room is not converted (or its binding is off). */
export async function masterVoiceOf(
  room: Pick<RoomRow, 'bindingId'>,
): Promise<MasterVoiceConfig | null> {
  const pair = await heldBindingWithConnection(room.bindingId);
  if (!pair?.binding.active) return null;
  return masterVoiceTermsOf(pair.binding.config);
}

/** The ids of the projects whose masters a message of this room wakes: the room's home and every slug the block names, the home alone in a room kept to it. */
export async function mastersOfVoicedRoom(
  room: Pick<RoomRow, 'projectId'> & Partial<Pick<RoomRow, 'kind' | 'scope'>>,
  terms: MasterVoiceConfig,
): Promise<string[]> {
  if (homeOnly(room)) return [room.projectId];
  const siblings = await orgSiblingProjects(room.projectId);
  if (!siblings.some((p) => p.id === room.projectId)) {
    throw new Error(
      `master voice: room of ${room.projectId} has no home project in its organization`,
    );
  }
  const named = terms.projects.map((slug) => {
    const project = siblings.find((p) => p.slug === slug);
    if (!project) {
      throw new Error(
        `master voice: ${slug} is named by the binding's masterVoice but is no project of its organization`,
      );
    }
    return project.id;
  });
  return [...new Set([room.projectId, ...named])];
}

/** Whether `projectId`'s master voices a room: an active chat binding of its organization carries `masterVoice` and reaches it, by `mastersOfVoicedRoom`'s rule. */
export async function voicesARoom(projectId: string): Promise<boolean> {
  const siblings = new Set((await orgSiblingProjects(projectId)).map((p) => p.id));
  for (const { binding } of await listActiveBindingsForProvider('rocketchat')) {
    const terms = masterVoiceTermsOf(binding.config);
    const home = binding.projectId;
    if (!terms || !home || !siblings.has(home)) continue;
    if ((await mastersOfVoicedRoom({ projectId: home }, terms)).includes(projectId)) return true;
  }
  return false;
}

/**
 * The refusal a bot-to-master relay act takes in a converted room (ISS-1885): the master voices the
 * room, so a relay beside that would be the second path REQ-128 removes. Null for any other room.
 */
export async function relayClosedRefusal(
  room: Pick<RoomRow, 'bindingId' | 'rid'>,
  relay: string,
  instead: string,
): Promise<Outcome<never> | null> {
  if (!(await masterVoiceOf(room))) return null;
  return no(
    'SUPPORT_RELAY_CLOSED',
    '/action',
    `${room.rid} is voiced by its project's master (its binding carries \`masterVoice\`), so ${relay} is closed there: no room session stands between the person and the master. ${instead} Nothing was done.`,
  );
}

/** Wakes each master the message reaches, in the transaction that records it: the wake only brings its sweep sooner. */
export async function wakeMasters(
  tx: Parameters<typeof emitEvent>[0],
  projectIds: readonly string[],
  messageRow: string,
): Promise<void> {
  for (const projectId of projectIds) {
    await emitEvent(tx, 'roomAsk.asked', { projectId, askId: messageRow });
  }
}

/**
 * A text a master reads, scrubbed for the room as every other path does, except in a room its project's
 * master voices, where it is carried as written (ISS-1885, owner 17/12: no secret masking there).
 */
export async function scrubUnlessVoiced(room: RoomRow, text: string): Promise<string> {
  return (await masterVoiceOf(room)) ? text : scrubbedForRoom(room, text);
}

// What a room's binding grants its session (REQ-75 r5 BC-27, BC-28). The grant is policy on the
// binding (VISION kernel-hard-policy-soft); this is the gate. An act that needs an ability the room
// does not hold, or a target or host its grant does not name, is refused here by name before
// anything runs, and the refusal says who can grant it: the project's admins, in project settings.

import {
  answersOfBlock,
  SUPPORT_ABILITY_MEANING,
  type SupportAbility,
  type SupportAnswers,
  type SupportGrants,
  type SupportReaders,
  type SupportRoomConfig,
} from '@forge/contracts/support';
import { findBindingWithConnectionById } from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import { holderNames } from '../permissions/index.js';
import { no, type Outcome } from './outcome.js';
import type { RoomRow } from './store.js';

/**
 * What a voiced binding says of its room (ISS-1885): the voice's own `grants`, `readers`, `answers` and `rooms`
 * in the shape of a room block, null where the binding names no `masterVoice`. An `agent` block beside
 * a `masterVoice` is refused on write and removed by migration 0740, so there is no second source.
 */
function voicedRoomConfigOf(config: RocketChatBindingConfig | null): SupportRoomConfig | null {
  const voice = config?.masterVoice;
  if (!voice) return null;
  const { grants, readers, answers, rooms } = voice;
  return {
    ...(grants ? { grants } : {}),
    ...(readers ? { readers } : {}),
    ...(answers ? { answers } : {}),
    ...(rooms ? { rooms } : {}),
  };
}

/**
 * A room's `support` block as its binding holds it now, or a channel agent room's `agent` block (the
 * same shape, REQ-77), or a voiced binding's own `grants`, `readers` and `answers`; for an operations
 * room only the owner its block names (ISS-1951); null where there is none or the binding is gone.
 */
export async function supportConfigOf(room: RoomRow): Promise<SupportRoomConfig | null> {
  const pair = await findBindingWithConnectionById(room.bindingId);
  const config = (pair?.binding.config ?? null) as RocketChatBindingConfig | null;
  // a voiced binding's room reads the voice's own grants, readers and answers, whatever kind it is
  // held as (ISS-1885): the leftover `agent` block it was moved from is gone
  const voiced = voicedRoomConfigOf(config);
  if (voiced) return voiced;
  if (room.kind === 'operations') return operationsOwnerConfig(config?.operations?.owner);
  return (room.kind === 'agent' ? config?.agent : config?.support) ?? null;
}

/**
 * The grant an operations room holds when its block names an owner (ISS-1951): the default
 * abilities, unchanged, plus the owner, so every owner check reads him the way it reads a
 * `grants.owner`. Null where the block names none: the room then has no owner, and a check that
 * needs one refuses by name; it is never widened to the owner group.
 */
export function operationsOwnerConfig(owner: string | null | undefined): SupportRoomConfig | null {
  return owner ? { grants: { ...DEFAULT_GRANT, owner } } : null;
}

/**
 * Who reads a room (ISS-872): an operations room's team; a channel agent's owner room, its owner,
 * read here as the team; otherwise the group's own `rooms` entry (ISS-874), then the binding's
 * `readers`, the product's users when it names none.
 */
export function readersOfConfig(
  room: Pick<RoomRow, 'kind' | 'rid'>,
  config: SupportRoomConfig | null,
): SupportReaders {
  if (room.kind === 'operations') return 'team';
  if (room.kind === 'agent' && config?.ownerRoom === room.rid) return 'team';
  return config?.rooms?.[room.rid]?.readers ?? config?.readers ?? 'users';
}

/**
 * Whether only the team reads the room whatever its binding's `readers` says (ISS-1466): an
 * operations room, or a channel agent's owner room. A support room whose binding says `readers: team`
 * is a room the product's people may still sit in, so a master's post there is read as theirs.
 */
export async function teamOnlyRoom(room: RoomRow): Promise<boolean> {
  if (room.kind === 'operations') return true;
  return room.kind === 'agent' && (await supportConfigOf(room))?.ownerRoom === room.rid;
}

/**
 * Which messages of a group reach its session: the group's own `rooms` entry (ISS-874), then the
 * binding's `answers`, every message when it names none.
 */
export function answersOfConfig(
  room: Pick<RoomRow, 'rid'>,
  config: SupportRoomConfig | null,
): SupportAnswers {
  return answersOfBlock(config, room.rid);
}

/** Who reads a room, by its binding as it holds it now. */
export async function readersOf(room: RoomRow): Promise<SupportReaders> {
  return readersOfConfig(room, await supportConfigOf(room));
}

/**
 * What a room agent holds where its binding names no grant (ISS-1243 item 16): what a support person
 * does without a target or a host named for it, recording work for the team and moving an issue as
 * the member who asked, under that member's own permissions. A grant the binding names replaces it,
 * and the project's deny list (`act-deny.ts`) keeps the serious acts from every room either way.
 */
export const DEFAULT_GRANT: SupportGrants = { abilities: ['file_items', 'deliver'] };

/** What the room holds: its binding's grant, or the default where it names none. */
export function grantsOf(config: SupportRoomConfig | null): SupportGrants {
  return config?.grants ?? DEFAULT_GRANT;
}

/** Where a grant is made, said the same way by every refusal. */
const WHERE = 'Project settings → Integrations → Rocket.Chat';

/** The people who can change a room's grant: the project's admins, by name. */
export async function granters(projectId: string): Promise<string> {
  const names = await holderNames('project.admin', projectId);
  return names.length > 0
    ? `a project admin (${names.join(', ')}) grants it in ${WHERE}`
    : `nobody holds project admin on this project, so an organization admin must first name one; a project admin then grants it in ${WHERE}`;
}

const held = (g: SupportGrants) =>
  g.abilities.length > 0
    ? `This room holds ${g.abilities.map((a) => `\`${a}\``).join(', ')}.`
    : 'This room holds no ability.';

/**
 * Null when the room may take the act: it holds `ability` and, where one is named, its grant names
 * the target or host. Otherwise the refusal naming the ability, what the room holds, and who can
 * grant it.
 */
export async function abilityRefusal(
  room: RoomRow,
  grants: SupportGrants,
  ability: SupportAbility,
  reach?: { host?: string; target?: string },
): Promise<Outcome<never> | null> {
  const meaning = SUPPORT_ABILITY_MEANING[ability];
  if (!grants.abilities.includes(ability)) {
    return no(
      'SUPPORT_ABILITY_NOT_GRANTED',
      '/action',
      `This room is not granted \`${ability}\` (${meaning}), so nothing was done. ${held(grants)} To grant it, ${await granters(room.projectId)}.`,
    );
  }
  if (reach?.host !== undefined && !(grants.hosts ?? []).includes(reach.host)) {
    return no(
      'SUPPORT_ABILITY_NOT_GRANTED',
      '/host',
      `This room may run commands on ${(grants.hosts ?? []).join(', ')}, and not on ${reach.host}, so nothing was run. To add a host, ${await granters(room.projectId)}.`,
    );
  }
  if (reach?.target !== undefined && !(grants.deployTargets ?? []).includes(reach.target)) {
    return no(
      'SUPPORT_ABILITY_NOT_GRANTED',
      '/target',
      `This room may deploy ${(grants.deployTargets ?? []).join(', ')}, and not ${reach.target}, so nothing was deployed. To add a target, ${await granters(room.projectId)}.`,
    );
  }
  return null;
}

/**
 * Whether the account the chat server signed is the owner the binding names (REQ-77 BC-12), by
 * the user id it signed, never a name: owner mode or not, his instructions are channel rules
 * (ISS-876).
 */
export function isNamedOwner(grants: SupportGrants, userId: string | null | undefined): boolean {
  return Boolean(userId && grants.owner && grants.owner === userId);
}

/** Whether the account the chat server signed is the owner a channel agent's owner mode obeys (REQ-77 BC-20). */
export function isOwner(grants: SupportGrants, userId: string | null | undefined): boolean {
  return grants.abilities.includes('owner_mode') && isNamedOwner(grants, userId);
}

/**
 * Whether the writer may confirm a change this room's grant waits on (a build, a deploy, a host
 * change): a confirmer the grant names, by the username the server signed; or, under owner mode,
 * the owner, by the user id the server signed (REQ-77 BC-21).
 */
export function isConfirmer(
  grants: SupportGrants,
  writer: { key: string | null; label: string | null },
): boolean {
  if (isOwner(grants, writer.key)) return true;
  if (!writer.label) return false;
  const name = writer.label.toLowerCase();
  return (grants.confirmers ?? []).some((c) => c.toLowerCase() === name);
}

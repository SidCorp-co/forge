// One act that sets a Rocket.Chat room up for a project and proves it (ISS-2327): the group, the bot,
// the binding through its own door, a round trip, then the named people. A step that fails is refused
// by name with what was made before it, and a room is `working` only with its round trip passed and a
// master there to answer it.

import { randomUUID } from 'node:crypto';
import type { ActorAgency } from '@forge/contracts/permissions';
import { SCHEMA_BASE } from '@forge/contracts/project-config';
import type { SupportRefusalCode } from '@forge/contracts/support';
import type { RoomSetupRequest } from '@forge/contracts/support-channel';
import {
  type BindingWithConnection,
  decryptConnectionSecrets,
  findConnectionById,
  listActiveBindingsForProjectProvider,
} from '../integrations/index.js';
import {
  createPrivateGroup,
  fetchBotMembership,
  fetchRoomMembers,
  findChatAccount,
  inviteToGroup,
  type RocketChatBindingConfig,
  type RocketChatRestAuth,
} from '../integrations/rocketchat/index.js';
import { loadProjectAccess } from '../lib/authz.js';
import { RefusalError } from '../lib/refusal.js';
import { requireMasterAct } from '../permissions/index.js';
import {
  planBinding,
  readBinding,
  readGateProfile,
  slotFor,
  writeBinding,
} from '../project-config/index.js';
import { findProjectSlugs } from '../projects/index.js';
import { provenAtOf, roundTrip } from './room-probe.js';
import { masterAbsence } from './room-unanswered.js';
import { ensureSupportRoom } from './rooms.js';

const SECOND_LABEL = 'voiced-rooms';

export interface RoomSetup {
  state: 'working' | 'set_up_not_answered';
  /** Why a room set up and proven is not answered; null where it works. */
  why: string | null;
  rid: string;
  name: string;
  bindingId: string;
  roundTrip: { provenAt: string; reused: boolean };
  people: string[];
  done: string[];
}

interface Progress {
  rid: string | null;
  bindingId: string | null;
  done: string[];
}

function refusal(
  made: Progress,
  step: string,
  code: SupportRefusalCode,
  why: string,
): RefusalError {
  const half = made.done.length > 0;
  const next =
    made.rid === null
      ? 'Nothing was made.'
      : `Made before it: ${made.done.join('; ')}. The room is not working. Finish it by calling this again with rid "${made.rid}" in place of name, or undo it: take ${made.rid} out of the binding's rids (bindings.write) and delete the group on the chat server.`;
  const err = new RefusalError(
    [{ code, path: `/step/${step}`, detail: `the ${step} step failed: ${why}. ${next}` }],
    'SUPPORT_REFUSED',
  ).withDetails({ step, rid: made.rid, bindingId: made.bindingId, done: made.done });
  return half ? err.leftPartWay() : err;
}

/** The project's binding whose rooms its master voices and that this room can join, or none. */
async function voicedBindingOf(
  projectId: string,
  slug: string,
  input: RoomSetupRequest,
): Promise<{ voiced: BindingWithConnection | null; any: boolean }> {
  const pairs = await listActiveBindingsForProjectProvider(projectId, 'rocketchat');
  const usable = pairs.filter(({ binding }) => {
    const c = (binding.config ?? {}) as RocketChatBindingConfig;
    return (
      c.masterVoice &&
      !c.support &&
      !c.operations &&
      c.masterVoice.projects.includes(slug) &&
      (!input.connectionId || binding.connectionId === input.connectionId)
    );
  });
  const holding = usable.find(({ binding }) =>
    ((binding.config as RocketChatBindingConfig).rids ?? []).includes(input.rid ?? ''),
  );
  return { voiced: holding ?? usable[0] ?? null, any: pairs.length > 0 };
}

/** The binding document that puts `rid` in the project's voiced rooms; null `raw` where it is already there. */
async function bindingWriteFor(args: {
  projectId: string;
  slug: string;
  input: RoomSetupRequest;
  made: Progress;
}): Promise<{
  connectionId: string;
  bindingId: string;
  baseRevision: number | null;
  raw: ((rid: string) => Record<string, unknown>) | null;
}> {
  const { projectId, slug, input, made } = args;
  const refused = (why: string) => refusal(made, 'binding', 'ROOM_SETUP_BINDING_REFUSED', why);
  const { voiced, any } = await voicedBindingOf(projectId, slug, input);
  if (voiced) {
    const read = await readBinding(projectId, voiced.binding.id);
    if (!read?.ok) {
      throw refused(`binding ${voiced.binding.id} has no binding document to write`);
    }
    const { document, revision } = read.held;
    const target = document.target as unknown as RocketChatBindingConfig;
    const rids = target.rids ?? [];
    const held = input.rid !== undefined && rids.includes(input.rid);
    return {
      connectionId: voiced.binding.connectionId,
      bindingId: voiced.binding.id,
      baseRevision: revision,
      raw: held
        ? null
        : (rid) => {
            const block = target.masterVoice as NonNullable<typeof target.masterVoice>;
            const differs = (block.readers ?? 'users') !== input.readers;
            return {
              ...document,
              target: {
                ...target,
                rids: [...rids, rid],
                masterVoice: differs
                  ? {
                      ...block,
                      rooms: { ...block.rooms, [rid]: { readers: input.readers } },
                    }
                  : block,
              },
            };
          },
    };
  }
  if (!input.connectionId) {
    throw refused(
      `project \`${slug}\` has no active Rocket.Chat binding whose rooms its own master voices; name \`connectionId\`, the bot connection to bind`,
    );
  }
  const connectionId = input.connectionId;
  const label = any ? SECOND_LABEL : '';
  const slot = await slotFor(projectId, 'rocketchat', label, 'service');
  return {
    connectionId,
    bindingId: slot.bindingId,
    baseRevision: slot.baseRevision,
    raw: (rid) => ({
      $schema: `${SCHEMA_BASE}/binding-v1.json`,
      version: 1,
      id: slot.bindingId,
      role: 'service',
      connection: connectionId,
      active: true,
      target: {
        provider: 'rocketchat',
        ...(label ? { label } : {}),
        rids: [rid],
        masterVoice: { projects: [slug], readers: input.readers },
      },
    }),
  };
}

const said = (refusals: readonly { code: string; path: string; detail: string }[]) =>
  refusals.map((r) => `${r.code} at ${r.path || '/'}: ${r.detail}`).join('; ');

async function botAuthOf(connectionId: string, made: Progress): Promise<RocketChatRestAuth> {
  const conn = await findConnectionById(connectionId);
  const serverUrl = (conn?.config as { serverUrl?: string } | null)?.serverUrl;
  const secrets = conn
    ? decryptConnectionSecrets<{ authToken?: string; userId?: string }>(conn)
    : null;
  if (!serverUrl || !secrets?.authToken || !secrets.userId) {
    throw refusal(
      made,
      'bot',
      'ROOM_SETUP_BOT_UNUSABLE',
      `connection ${connectionId} holds no serverUrl or bot credential`,
    );
  }
  return { serverUrl, authToken: secrets.authToken, userId: secrets.userId };
}

export async function setUpRoom(
  caller: { userId: string; agency: ActorAgency },
  projectId: string,
  input: RoomSetupRequest,
): Promise<RoomSetup> {
  const access = await loadProjectAccess(projectId, caller.userId);
  requireMasterAct(
    access,
    'project.admin',
    { agency: caller.agency, profile: await readGateProfile(projectId) },
    'setting up a chat room',
  );
  const slug = (await findProjectSlugs([projectId])).get(projectId) ?? '';
  const made: Progress = { rid: null, bindingId: null, done: [] };

  // the binding is judged by its own door before anything is made on the chat server
  const binding = await bindingWriteFor({ projectId, slug, input, made });
  if (binding.raw) {
    const planned = await planBinding({
      projectId,
      bindingId: binding.bindingId,
      userId: caller.userId,
      baseRevision: binding.baseRevision,
      raw: binding.raw(input.rid ?? `unmade-${randomUUID()}`),
    });
    if (!planned.ok) {
      throw refusal(made, 'binding', 'ROOM_SETUP_BINDING_REFUSED', said(planned.refusals));
    }
  }

  const auth = await botAuthOf(binding.connectionId, made);
  const clean = (why: string) => why.split(auth.authToken).join('[redacted]');
  const accounts: { username: string; userId: string }[] = [];
  for (const username of input.people) {
    const found = await findChatAccount(auth, username);
    if (!found.ok) {
      throw refusal(
        made,
        'people',
        'ROOM_SETUP_PERSON_UNKNOWN',
        `the chat server knows no account \`${username}\` (${clean(found.why)})`,
      );
    }
    accounts.push({ username, userId: found.userId });
  }

  let rid: string;
  let name: string;
  if (input.rid !== undefined) {
    const member = await fetchBotMembership(auth, input.rid);
    if (member.state !== 'member') {
      throw refusal(
        made,
        'group',
        'ROOM_SETUP_GROUP_REFUSED',
        `the bot is no member of group ${input.rid} (${member.state === 'unreachable' ? clean(member.why) : member.state})`,
      );
    }
    rid = input.rid;
    name = member.name ?? input.rid;
    made.done.push(`found group ${name} (${rid})`);
  } else {
    name = input.name as string;
    const group = await createPrivateGroup(auth, name);
    if (!group.ok) {
      throw refusal(
        made,
        'group',
        'ROOM_SETUP_GROUP_REFUSED',
        `the chat server created no group \`${name}\`: ${clean(group.why)}`,
      );
    }
    rid = group.rid;
    made.done.push(`created group ${name} (${rid}) with the bot`);
  }
  made.rid = rid;

  if (binding.raw) {
    const written = await writeBinding({
      projectId,
      bindingId: binding.bindingId,
      userId: caller.userId,
      baseRevision: binding.baseRevision,
      raw: binding.raw(rid),
    });
    if (!written.ok) {
      throw refusal(made, 'binding', 'ROOM_SETUP_BINDING_REFUSED', said(written.refusals));
    }
    made.done.push(`bound it in binding ${binding.bindingId}`);
  }
  made.bindingId = binding.bindingId;

  const room = await ensureSupportRoom({
    projectId,
    bindingId: binding.bindingId,
    connectionId: binding.connectionId,
    rid,
    room: { kind: 'support', support: {} },
  });
  const members = await fetchRoomMembers(auth, rid);
  if (!members) {
    throw refusal(
      made,
      'round-trip',
      'ROOM_SETUP_PROBE_NOT_SENT',
      'the chat server did not list the group’s members, so a test line cannot be known to reach no person',
    );
  }
  const present = new Set(members.map((m) => m.userId));
  const others = members.filter((m) => m.userId !== auth.userId);
  let proof: RoomSetup['roundTrip'];
  if (others.length === 0) {
    const trip = await roundTrip({ room, connectionId: binding.connectionId, auth, slug });
    if (!trip.ok) throw refusal(made, 'round-trip', trip.code, clean(trip.why));
    proof = { provenAt: new Date().toISOString(), reused: false };
    made.done.push('proved the round trip and removed the test line');
  } else {
    const provenAt = await provenAtOf(room);
    if (!provenAt) {
      throw refusal(
        made,
        'round-trip',
        'ROOM_SETUP_ROOM_HAS_PEOPLE',
        `group ${rid} already holds ${others.map((m) => m.username).join(', ')} and no round trip of it passed; the test line is written only into a group holding the bot alone, so no person reads it`,
      );
    }
    proof = { provenAt, reused: true };
  }

  for (const person of accounts.filter((a) => !present.has(a.userId))) {
    const invited = await inviteToGroup(auth, rid, person.userId);
    if (!invited.ok) {
      throw refusal(
        made,
        'invite',
        'ROOM_SETUP_INVITE_REFUSED',
        `the chat server did not add \`${person.username}\`: ${clean(invited.why)}`,
      );
    }
    made.done.push(`added ${person.username}`);
  }

  const absence = await masterAbsence(projectId);
  return {
    state: absence ? 'set_up_not_answered' : 'working',
    why: absence ? `set up, not answered: ${absence}` : null,
    rid,
    name,
    bindingId: binding.bindingId,
    roundTrip: proof,
    people: accounts.map((a) => a.username),
    done: made.done,
  };
}

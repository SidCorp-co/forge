import {
  answersOfBlock,
  SUPPORT_READERS,
  type SupportAnswers,
  type SupportRoomConfig,
} from '@forge/contracts/support';
import type { BindingTargetRefusal, VerifyBindingTargetArgs } from '../index.js';
import { listActiveBindingsNamingRid, listActiveDeployBindingsForProvider } from '../index.js';
import {
  agentProjectsGate,
  agentSwitchGate,
  briefGrantGate,
  roomDelegationGate,
} from './room-handlers.js';

type Settled =
  | { ok: true; config: Record<string, unknown> }
  | { ok: false; refusals: BindingTargetRefusal[] };

/**
 * A binding that carries `support` names exactly one room: one group, one session (REQ-75 BC-10).
 * One that carries `operations` names rooms each answered by a session of its own (BC-20). One that
 * carries `agent` names any number of rooms, all answered by the project's one channel agent
 * (REQ-77 BC-1). A binding carries at most one of the three, so no group is answered twice; one with
 * none is the team assistant's and keeps any number of rooms. `owner_mode` is granted only to a
 * channel agent (REQ-77 BC-20). Whatever it carries, the groups it names in `outsideRids` are
 * answered by an agent outside Forge, so a group named in `rids` too would be answered twice:
 * refused (REQ-75 r6).
 */
export async function settleSupportRoom(args: {
  bindingId: string;
  config: Record<string, unknown>;
  held: Record<string, unknown> | null;
}): Promise<Settled> {
  const voiceBesideAgent = voiceBesideAgentRefusals(args.config);
  if (voiceBesideAgent.length > 0) return { ok: false, refusals: voiceBesideAgent };
  const support = args.config.support !== undefined && args.config.support !== null;
  const operations = args.config.operations !== undefined && args.config.operations !== null;
  const answered = Array.isArray(args.config.rids) ? args.config.rids : [];
  const outside = Array.isArray(args.config.outsideRids) ? args.config.outsideRids : [];
  const twice = outside.flatMap((rid, i) => (answered.includes(rid) ? [{ rid, i }] : []));
  if (twice.length > 0) {
    return {
      ok: false,
      refusals: twice.map(({ rid, i }) => ({
        code: 'SUPPORT_ROOM_TWO_KINDS' as const,
        path: `/outsideRids/${i}`,
        detail: `group ${rid} is in \`rids\`, answered by Forge, and in \`outsideRids\`, answered by an agent outside Forge; name it in one of the two`,
      })),
    };
  }
  const agent = args.config.agent !== undefined && args.config.agent !== null;
  const kinds = [support && 'support', operations && 'operations', agent && 'agent'].filter(
    (k): k is string => Boolean(k),
  );
  if (kinds.length > 1) {
    return {
      ok: false,
      refusals: [
        {
          code: 'SUPPORT_ROOM_TWO_KINDS',
          path: `/${kinds[1]}`,
          detail: `a binding's rooms are a support group (\`support\`), operations rooms (\`operations\`) or a channel agent's (\`agent\`), never more than one; this one carries ${kinds.map((k) => `\`${k}\``).join(' and ')}`,
        },
      ],
    };
  }
  const ownerMode = (block: unknown) =>
    ((block as { grants?: { abilities?: string[] } } | null)?.grants?.abilities ?? []).includes(
      'owner_mode',
    );
  if (support && (args.config.support as { projects?: unknown } | null)?.projects !== undefined) {
    return {
      ok: false,
      refusals: [
        {
          code: 'SUPPORT_AGENT_PROJECTS_NOT_AGENT',
          path: '/support/projects',
          detail:
            "following other projects is a channel agent's: move this binding's block from `support` to `agent`, or drop projects",
        },
      ],
    };
  }
  if (support && ownerMode(args.config.support)) {
    return {
      ok: false,
      refusals: [
        {
          code: 'SUPPORT_OWNER_MODE_NOT_AGENT',
          path: '/support/grants/abilities',
          detail:
            "owner_mode is granted only to a channel agent: move this binding's block from `support` to `agent`, or drop owner_mode",
        },
      ],
    };
  }
  const threadsRefused = projectThreadRefusals(args.config, answered);
  if (threadsRefused.length > 0) return { ok: false, refusals: threadsRefused };
  const roomsRefused = roomOverrideRefusals(args.config, { support, answered });
  if (roomsRefused.length > 0) return { ok: false, refusals: roomsRefused };
  const checksRefused = checkRefusals(args.config, { support, agent, answered });
  if (checksRefused.length > 0) return { ok: false, refusals: checksRefused };
  const ownerRoomRefused = ownerRoomRefusals(args.config, { support, answered });
  if (ownerRoomRefused.length > 0) return { ok: false, refusals: ownerRoomRefused };
  // an operations binding attaches any number of rooms, each with a session of its own (BC-20)
  const readersSettled = (): Settled => {
    const refusals = readersMissingRefusals(args.config, args.held, { support, agent, answered });
    return refusals.length > 0 ? { ok: false, refusals } : { ok: true, config: args.config };
  };
  if (!support) return readersSettled();
  const rids = Array.isArray(args.config.rids) ? args.config.rids : [];
  if (rids.length !== 1) {
    return {
      ok: false,
      refusals: [
        {
          code: 'SUPPORT_ROOM_NOT_ONE_GROUP',
          path: '/rids',
          detail: `a support binding names exactly one Rocket.Chat group, which its one session answers; this one names ${rids.length}. Bind each group from its own project, or drop support to keep a team room.`,
        },
      ],
    };
  }
  return readersSettled();
}

/**
 * A support or channel-agent block newly bound names who reads each group (ISS-1602): a team room and
 * a users' room are read differently, and a default taken in silence made a team room a users' one.
 * A group the agent's `rooms` names carries its own readers; a block the binding already held is not
 * asked again, so changing another setting of an existing binding is unchanged.
 */
function readersMissingRefusals(
  config: Record<string, unknown>,
  held: Record<string, unknown> | null,
  kinds: { support: boolean; agent: boolean; answered: readonly unknown[] },
): BindingTargetRefusal[] {
  type Block = { readers?: string; rooms?: Record<string, { readers?: string }> } | null;
  const key = kinds.support ? 'support' : kinds.agent ? 'agent' : null;
  if (!key) return [];
  if (held?.[key] !== undefined && held[key] !== null) return [];
  const block = config[key] as Block;
  if (block?.readers !== undefined) return [];
  const uncovered = kinds.answered.filter((rid) => !block?.rooms?.[String(rid)]?.readers);
  if (key === 'agent' && kinds.answered.length > 0 && uncovered.length === 0) return [];
  return [
    {
      code: 'SUPPORT_ROOM_READERS_MISSING',
      path: `/${key}/readers`,
      detail: `the \`${key}\` block names no \`readers\`, and a team room and a users' room read differently; set \`readers\` to one of ${SUPPORT_READERS.map((r) => `"${r}"`).join(', ')} ("users": the product's people read it, plain words only; "team": the team reads it, detail allowed)${key === 'agent' ? ', or name each group in `rooms`' : ''}`,
    },
  ];
}

/**
 * Each project's thread in an operations room (ISS-934) is kept per room the binding names: a thread
 * of a room it does not name would take posts nowhere.
 */
function projectThreadRefusals(
  config: Record<string, unknown>,
  answered: readonly unknown[],
): BindingTargetRefusal[] {
  const threads = (config.operations as { threads?: Record<string, unknown> } | null)?.threads;
  return Object.keys(threads ?? {}).flatMap((rid) =>
    answered.includes(rid)
      ? []
      : [
          {
            code: 'SUPPORT_ROOM_OVERRIDE_UNKNOWN' as const,
            path: `/operations/threads/${rid}`,
            detail: `group ${rid} is no room this binding names, so a project's thread there would take no post; name one of ${answered.join(', ') || 'the rooms in `rids`'}`,
          },
        ],
  );
}

/**
 * A channel agent's per-group `rooms` (ISS-874): each names a group the binding answers, and none
 * makes the owner's room a users' room, which is read by the owner alone. A support group's block
 * names one group, whose readers and answers are the block's own.
 */
function roomOverrideRefusals(
  config: Record<string, unknown>,
  held: { support: boolean; answered: readonly unknown[] },
): BindingTargetRefusal[] {
  type Block = { rooms?: Record<string, { readers?: string }>; ownerRoom?: string } | null;
  if (held.support && (config.support as Block)?.rooms !== undefined) {
    return [
      {
        code: 'SUPPORT_ROOM_OVERRIDE_UNKNOWN',
        path: '/support/rooms',
        detail:
          "per-group readers and answers are a channel agent's: a support group's block names its one group's in readers and answers",
      },
    ];
  }
  const block = config.agent as Block | undefined;
  return Object.entries(block?.rooms ?? {}).flatMap(([rid, entry]) => {
    if (!held.answered.includes(rid)) {
      return [
        {
          code: 'SUPPORT_ROOM_OVERRIDE_UNKNOWN' as const,
          path: `/agent/rooms/${rid}`,
          detail: `group ${rid} is no group this binding's agent answers, so its readers and answers would apply nowhere; name one of ${held.answered.join(', ') || 'the groups in `rids`'}`,
        },
      ];
    }
    if (rid === block?.ownerRoom && entry.readers === 'users') {
      return [
        {
          code: 'SUPPORT_ROOM_OVERRIDE_UNKNOWN' as const,
          path: `/agent/rooms/${rid}/readers`,
          detail: `group ${rid} is the owner's room, which the owner reads; it cannot be a users' room: drop its readers, or name another owner's room`,
        },
      ];
    }
    return [];
  });
}

/**
 * The owner's room is a channel agent's (ISS-872): the one group where it acts as the owner, with his
 * consent, so it is one of the groups the binding answers, and a support group's block names none.
 * It takes no question for the owner: every ask goes to the technical channel (ISS-1246).
 */
function ownerRoomRefusals(
  config: Record<string, unknown>,
  held: { support: boolean; answered: readonly unknown[] },
): BindingTargetRefusal[] {
  const ownerRoomOf = (block: unknown) =>
    (block as { ownerRoom?: string } | null)?.ownerRoom ?? null;
  if (held.support && ownerRoomOf(config.support)) {
    return [
      {
        code: 'SUPPORT_OWNER_ROOM_UNKNOWN',
        path: '/support/ownerRoom',
        detail:
          "the owner's room is a channel agent's, where it acts as the owner: move this binding's block from `support` to `agent`, or drop ownerRoom",
      },
    ];
  }
  const room = ownerRoomOf(config.agent);
  if (!room || held.answered.includes(room)) return [];
  return [
    {
      code: 'SUPPORT_OWNER_ROOM_UNKNOWN',
      path: '/agent/ownerRoom',
      detail: `the owner's room ${room} is no group this binding's agent answers, so the owner's consent would be taken nowhere; name one of ${held.answered.join(', ') || 'the groups in `rids`'}`,
    },
  ];
}

/**
 * Scheduled checks are a channel agent's (REQ-77 BC-13): refused on a support group's block, and a
 * check naming a group the binding does not answer is refused, since its finding would go nowhere.
 */
function checkRefusals(
  config: Record<string, unknown>,
  held: { support: boolean; agent: boolean; answered: readonly unknown[] },
): BindingTargetRefusal[] {
  const checksOf = (block: unknown) =>
    ((block as { checks?: { name: string; rid: string }[] } | null)?.checks ?? []) as {
      name: string;
      rid: string;
    }[];
  if (held.support && checksOf(config.support).length > 0) {
    return [
      {
        code: 'SUPPORT_CHECK_NOT_AGENT',
        path: '/support/checks',
        detail:
          "scheduled checks are a channel agent's: move this binding's block from `support` to `agent`, or drop checks",
      },
    ];
  }
  if (!held.agent) return [];
  return checksOf(config.agent).flatMap((c, i) =>
    held.answered.includes(c.rid)
      ? []
      : [
          {
            code: 'SUPPORT_CHECK_ROOM_UNKNOWN' as const,
            path: `/agent/checks/${i}/rid`,
            detail: `check ${c.name} posts in group ${c.rid}, which this binding's agent does not answer; name one of ${held.answered.join(', ') || 'the groups in `rids`'}`,
          },
        ],
  );
}

/**
 * One session answers a group (ISS-874): a group this binding names in `rids` that another active
 * binding on the same chat server already answers is refused, whichever project holds that binding.
 * Two bindings answering every message of one group would be two answerers; a channel agent that
 * answers for several projects follows them through `agent.projects` instead. A binding answering
 * only mentions in the group is no answerer of it: it speaks when named, beside the one that answers
 * every message (ISS-1220, owner 2026-11-12: #sid-email is sidcorp-mail's, sid-desk is named there).
 */
async function answeredTwiceRefusals(
  args: VerifyBindingTargetArgs,
): Promise<BindingTargetRefusal[]> {
  const rids = Array.isArray(args.config.rids) ? (args.config.rids as string[]) : [];
  const server = serverOf(args.connection.config);
  const out: BindingTargetRefusal[] = [];
  for (const [i, rid] of rids.entries()) {
    if (answersIn(args.config, rid) === 'mentions') continue;
    const other = (await listActiveBindingsNamingRid('rocketchat', rid)).find(
      (pair) =>
        pair.binding.id !== args.bindingId &&
        answersIn(pair.binding.config, rid) !== 'mentions' &&
        (pair.connection.id === args.connection.id ||
          (server !== null && serverOf(pair.connection.config) === server)),
    );
    if (!other) continue;
    out.push({
      code: 'SUPPORT_ROOM_ANSWERED_TWICE',
      path: `/rids/${i}`,
      detail: `group ${rid} is already answered by binding ${other.binding.id} of project ${other.binding.projectId}, so binding it here gives the group two answerers; to answer for several projects in one group, name the others in that binding's agent.projects; to speak there only when named, answer only mentions in it (answers: 'mentions', or rooms.<group>.answers on an agent block); or drop the group from it first`,
    });
  }
  return out;
}

/**
 * Which messages of group `rid` a binding answers, as the support domain reads it
 * (`support/grants.ts:answersOfConfig`): its block's own word for the group, else the block's, else
 * every message. An operations room has no such word and answers every message.
 */
function answersIn(config: unknown, rid: string): SupportAnswers {
  const c = (config ?? {}) as { agent?: SupportRoomConfig; support?: SupportRoomConfig };
  return answersOfBlock(c.agent ?? c.support ?? null, rid);
}

const serverOf = (config: unknown): string | null => {
  const url = (config as { serverUrl?: unknown } | null)?.serverUrl;
  return typeof url === 'string' ? url.trim().replace(/\/+$/, '').toLowerCase() : null;
};

/** A channel agent's `agent.projects`, checked by the support domain (`support/agent-projects.ts`). */
async function agentProjectRefusals(
  args: VerifyBindingTargetArgs,
): Promise<BindingTargetRefusal[]> {
  const named = (args.config.agent as { projects?: string[] } | null | undefined)?.projects ?? [];
  if (named.length === 0) return [];
  const held = (args.held?.agent as { projects?: string[] } | null | undefined)?.projects ?? [];
  return agentProjectsGate().refusals({
    projectId: args.projectId,
    userId: args.userId,
    named,
    held,
  });
}

/** A binding's `roomSession.projects`: each a project of the home's organization the writer may name (ISS-1678). */
async function roomSessionProjectRefusals(
  args: VerifyBindingTargetArgs,
): Promise<BindingTargetRefusal[]> {
  const named =
    (args.config.roomSession as { projects?: string[] } | null | undefined)?.projects ?? [];
  if (named.length === 0) return [];
  const held =
    (args.held?.roomSession as { projects?: string[] } | null | undefined)?.projects ?? [];
  return agentProjectsGate().refusals({
    projectId: args.projectId,
    userId: args.userId,
    named,
    held,
    block: 'roomSession',
  });
}

/**
 * A binding that names `masterVoice` carries no `agent` block (ISS-1885): the voice holds its own
 * `grants`, `readers` and `answers`, so the leftover block would be a second source for the room.
 * Refused by name on write, whatever the block holds.
 */
function voiceBesideAgentRefusals(config: Record<string, unknown>): BindingTargetRefusal[] {
  if (!config.masterVoice || !config.agent) return [];
  return [
    {
      code: 'MASTER_VOICE_WITH_AGENT',
      path: '/agent',
      detail:
        "a voiced room has no room agent: this binding names both `masterVoice` (the project master answers) and an `agent` block (a channel agent's persona, readers, answers and grants); the voice carries its own `grants`, `readers` and `answers`, so move them under `masterVoice` and drop `agent`, or drop `masterVoice`. Nothing was saved",
    },
  ];
}

/**
 * A binding's `masterVoice`: each slug a project of the home's organization the writer may name, and
 * never beside a `roomSession` (ISS-1885): a room has one voice, so the block that would add a second
 * is refused by name, never merged or preferred.
 */
async function masterVoiceRefusals(args: VerifyBindingTargetArgs): Promise<BindingTargetRefusal[]> {
  const block = args.config.masterVoice as { projects?: string[] } | null | undefined;
  if (!block) return [];
  if (args.config.roomSession) {
    return [
      {
        code: 'MASTER_VOICE_WITH_ROOM_SESSION',
        path: '/masterVoice',
        detail:
          'a room has one voice: this binding names both `masterVoice` (the project master answers) and `roomSession` (a room session answers); drop `roomSession` to convert the room, or drop `masterVoice`. Nothing was saved',
      },
    ];
  }
  const beside = voiceBesideAgentRefusals(args.config);
  if (beside.length > 0) return beside;
  const held =
    (args.held?.masterVoice as { projects?: string[] } | null | undefined)?.projects ?? [];
  return agentProjectsGate().refusals({
    projectId: args.projectId,
    userId: args.userId,
    named: block.projects ?? [],
    held,
    block: 'masterVoice',
  });
}

/**
 * A group the binding held in `outsideRids`, answered by a bot outside Forge, joins the channel agent
 * only through its switch (REQ-77 BC-16): the support domain names what still stands before it.
 */
async function switchRefusals(args: VerifyBindingTargetArgs): Promise<BindingTargetRefusal[]> {
  if (!args.config.agent) return [];
  const rids = Array.isArray(args.config.rids) ? (args.config.rids as string[]) : [];
  const held = args.held ?? {};
  const heldAnswered =
    held.agent && Array.isArray(held.rids) ? new Set(held.rids as string[]) : new Set<string>();
  const joining = rids.flatMap((rid, i) => (heldAnswered.has(rid) ? [] : [{ rid, i }]));
  if (joining.length === 0) return [];
  const heldOutside = Array.isArray(held.outsideRids) ? (held.outsideRids as string[]) : [];
  const refused = await agentSwitchGate().refusals({
    projectId: args.projectId,
    joining,
    heldOutside,
  });
  return refused.map((r) => ({ code: 'AGENT_SWITCH_NOT_READY' as const, ...r }));
}

/** A block's persona against its grants and the project's rulings (REQ-90 BC-11), by the support domain. */
async function briefRefusals(args: VerifyBindingTargetArgs): Promise<BindingTargetRefusal[]> {
  const out: BindingTargetRefusal[] = [];
  for (const at of ['/support', '/agent'] as const) {
    const block = args.config[at.slice(1)] as SupportRoomConfig | null | undefined;
    if (!block?.persona) continue;
    const refused = await briefGrantGate().refusals({ projectId: args.projectId, at, block });
    out.push(...refused.map((r) => ({ code: 'SUPPORT_BRIEF_CONTRADICTS_GRANT' as const, ...r })));
  }
  return out;
}

/**
 * A support group's grant names deploy targets by the project's own deploy bindings (REQ-75 r5
 * BC-27): one that is not an active Coolify binding of this project is refused by name at bind, so
 * a grant never names what nobody can deploy. A group an outside bot answered joins a channel agent
 * only through its switch (REQ-77 BC-16).
 */
export async function verifySupportGrant(
  args: VerifyBindingTargetArgs,
): Promise<BindingTargetRefusal[]> {
  const twice = await answeredTwiceRefusals(args);
  if (twice.length > 0) return twice;
  const voiced = await masterVoiceRefusals(args);
  if (voiced.length > 0) return voiced;
  const following = await agentProjectRefusals(args);
  if (following.length > 0) return following;
  const serving = await roomSessionProjectRefusals(args);
  if (serving.length > 0) return serving;
  const delegating = (await roomDelegationGate().refusals(args)).map((r) => ({
    ...r,
    code: r.code as BindingTargetRefusal['code'],
  }));
  if (delegating.length > 0) return delegating;
  const switching = await switchRefusals(args);
  if (switching.length > 0) return switching;
  const contradicting = await briefRefusals(args);
  if (contradicting.length > 0) return contradicting;
  type Granting = { grants?: { deployTargets?: string[] } } | undefined;
  const block = args.config.agent ? 'agent' : args.config.masterVoice ? 'masterVoice' : 'support';
  const named = (args.config[block] as Granting)?.grants?.deployTargets ?? [];
  if (named.length === 0) return [];
  const bound = new Set(
    (await listActiveDeployBindingsForProvider(args.projectId, 'coolify')).map((p) => p.binding.id),
  );
  return named.flatMap((id, i) =>
    bound.has(id)
      ? []
      : [
          {
            code: 'SUPPORT_GRANT_TARGET_UNKNOWN' as const,
            path: `/${block}/grants/deployTargets/${i}`,
            detail: `${id} is not an active deploy binding of this project, so this room could never deploy it; name one of ${[...bound].join(', ') || 'none — bind a deploy target first'}`,
          },
        ],
  );
}

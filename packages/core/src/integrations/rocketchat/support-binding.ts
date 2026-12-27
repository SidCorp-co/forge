import {
  answersOfBlock,
  type MasterVoiceConfig,
  SUPPORT_READERS,
  type SupportAnswers,
  type SupportRoomConfig,
} from '@forge/contracts/support';
import type { BindingTargetRefusal, VerifyBindingTargetArgs } from '../index.js';
import { listActiveBindingsNamingRid, listActiveDeployBindingsForProvider } from '../index.js';
import { agentProjectsGate, agentSwitchGate, briefGrantGate } from './room-handlers.js';

type Settled =
  | { ok: true; config: Record<string, unknown> }
  | { ok: false; refusals: BindingTargetRefusal[] };

/**
 * A binding that carries `support` names exactly one room: one group, one session (REQ-75 BC-10).
 * One that carries `operations` names rooms each answered by a session of its own (BC-20). A binding
 * that carries `masterVoice` has every room it names voiced by its project's master (ISS-2027), which
 * a `support` block beside it does not change. A binding carries at most one of the two blocks, so no
 * group is answered twice; one with none is the team assistant's and keeps any number of rooms. Whatever it carries, the groups it names in `outsideRids` are
 * answered by an agent outside Forge, so a group named in `rids` too would be answered twice:
 * refused (REQ-75 r6).
 */
export async function settleSupportRoom(args: {
  bindingId: string;
  config: Record<string, unknown>;
  held: Record<string, unknown> | null;
}): Promise<Settled> {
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
  if (support && operations) {
    return {
      ok: false,
      refusals: [
        {
          code: 'SUPPORT_ROOM_TWO_KINDS',
          path: '/operations',
          detail:
            "a binding's rooms are a support group (`support`) or operations rooms (`operations`), never both; this one carries `support` and `operations`",
        },
      ],
    };
  }
  const threadsRefused = projectThreadRefusals(args.config, answered);
  if (threadsRefused.length > 0) return { ok: false, refusals: threadsRefused };
  const voiceRefused = voiceRoomRefusals(args.config, answered);
  if (voiceRefused.length > 0) return { ok: false, refusals: voiceRefused };
  // an operations binding attaches any number of rooms, each with a session of its own (BC-20)
  const readersSettled = (): Settled => {
    const refusals = readersMissingRefusals(args.config, args.held, { support, answered });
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
 * A support block newly bound names who reads each group (ISS-1602): a team room and
 * a users' room are read differently, and a default taken in silence made a team room a users' one.
 * A block the binding already held is not
 * asked again, so changing another setting of an existing binding is unchanged.
 */
function readersMissingRefusals(
  config: Record<string, unknown>,
  held: Record<string, unknown> | null,
  kinds: { support: boolean; answered: readonly unknown[] },
): BindingTargetRefusal[] {
  type Block = { readers?: string } | null;
  if (!kinds.support) return [];
  if (held?.support !== undefined && held.support !== null) return [];
  const block = config.support as Block;
  if (block?.readers !== undefined) return [];
  return [
    {
      code: 'SUPPORT_ROOM_READERS_MISSING',
      path: '/support/readers',
      detail: `the \`support\` block names no \`readers\`, and a team room and a users' room read differently; set \`readers\` to one of ${SUPPORT_READERS.map((r) => `"${r}"`).join(', ')} ("users": the product's people read it, plain words only; "team": the team reads it, detail allowed)`,
    },
  ];
}

/**
 * Each project's thread in an operations room (ISS-934), and each room's own scope, is kept per room
 * the binding names: a thread of a room it does not name would take posts nowhere.
 */
function projectThreadRefusals(
  config: Record<string, unknown>,
  answered: readonly unknown[],
): BindingTargetRefusal[] {
  const operations = config.operations as {
    threads?: Record<string, unknown>;
    rooms?: Record<string, unknown>;
    rids?: string[];
  } | null;
  const unknown = (key: 'threads' | 'rooms', what: string) =>
    Object.keys(operations?.[key] ?? {}).flatMap((rid) =>
      answered.includes(rid)
        ? []
        : [
            {
              code: 'SUPPORT_ROOM_OVERRIDE_UNKNOWN' as const,
              path: `/operations/${key}/${rid}`,
              detail: `group ${rid} is no room this binding names, so ${what}; name one of ${answered.join(', ') || 'the rooms in `rids`'}`,
            },
          ],
    );
  const covered = (operations?.rids ?? []).flatMap((rid, i) =>
    answered.includes(rid)
      ? []
      : [
          {
            code: 'SUPPORT_ROOM_OVERRIDE_UNKNOWN' as const,
            path: `/operations/rids/${i}`,
            detail: `group ${rid} is no room this binding names in \`rids\`, so it cannot be one of its operations rooms; name one of ${answered.join(', ') || 'the rooms in `rids`'}`,
          },
        ],
  );
  return [
    ...covered,
    ...unknown('threads', "a project's thread there would take no post"),
    ...unknown('rooms', 'a scope for it would scope nothing'),
  ];
}

/**
 * A voiced binding's per-group `rooms` and its checks (ISS-2027): each names a group the binding
 * answers, so a readers or answers word, or a check's finding, never lands nowhere.
 */
function voiceRoomRefusals(
  config: Record<string, unknown>,
  answered: readonly unknown[],
): BindingTargetRefusal[] {
  const block = config.masterVoice as
    | { rooms?: Record<string, unknown>; checks?: { name: string; rid: string }[] }
    | null
    | undefined;
  const where = answered.join(', ') || 'the groups in `rids`';
  const rooms = Object.keys(block?.rooms ?? {}).flatMap((rid) =>
    answered.includes(rid)
      ? []
      : [
          {
            code: 'SUPPORT_ROOM_OVERRIDE_UNKNOWN' as const,
            path: `/masterVoice/rooms/${rid}`,
            detail: `group ${rid} is no group this binding's master voices, so its readers and answers would apply nowhere; name one of ${where}`,
          },
        ],
  );
  const checks = (block?.checks ?? []).flatMap((c, i) =>
    answered.includes(c.rid)
      ? []
      : [
          {
            code: 'SUPPORT_CHECK_ROOM_UNKNOWN' as const,
            path: `/masterVoice/checks/${i}/rid`,
            detail: `check ${c.name} names group ${c.rid}, which this binding's master does not voice; name one of ${where}`,
          },
        ],
  );
  return [...rooms, ...checks];
}

/**
 * One session answers a group (ISS-874): a group this binding names in `rids` that another active
 * binding on the same chat server already answers is refused, whichever project holds that binding.
 * Two bindings answering every message of one group would be two answerers; a master that
 * answers for several projects names them in `masterVoice.projects` instead. A binding answering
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
      detail: `group ${rid} is already answered by binding ${other.binding.id} of project ${other.binding.projectId}, so binding it here gives the group two answerers; to answer for several projects in one group, name the others in that binding's masterVoice.projects; to speak there only when named, answer only mentions in it (answers: 'mentions', or rooms.<group>.answers on a masterVoice block); or drop the group from it first`,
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
  const c = (config ?? {}) as { masterVoice?: MasterVoiceConfig; support?: SupportRoomConfig };
  return answersOfBlock(c.support ?? c.masterVoice ?? null, rid);
}

const serverOf = (config: unknown): string | null => {
  const url = (config as { serverUrl?: unknown } | null)?.serverUrl;
  return typeof url === 'string' ? url.trim().replace(/\/+$/, '').toLowerCase() : null;
};

/**
 * A binding's `masterVoice`: each slug a project of the home's organization the writer may name (ISS-1885), the
 * one room-voice model (ISS-2027).
 */
async function masterVoiceRefusals(args: VerifyBindingTargetArgs): Promise<BindingTargetRefusal[]> {
  const block = args.config.masterVoice as { projects?: string[] } | null | undefined;
  if (!block) return [];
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
 * A group the binding held in `outsideRids`, answered by a bot outside Forge, joins the master's voice
 * only through its switch (REQ-77 BC-16): the support domain names what still stands before it.
 */
async function switchRefusals(args: VerifyBindingTargetArgs): Promise<BindingTargetRefusal[]> {
  if (!args.config.masterVoice) return [];
  const rids = Array.isArray(args.config.rids) ? (args.config.rids as string[]) : [];
  const held = args.held ?? {};
  const heldAnswered =
    held.masterVoice && Array.isArray(held.rids)
      ? new Set(held.rids as string[])
      : new Set<string>();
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
  for (const at of ['/support'] as const) {
    const block = args.config[at.slice(1)] as SupportRoomConfig | null | undefined;
    if (!block?.persona) continue;
    const refused = await briefGrantGate().refusals({ projectId: args.projectId, at, block });
    out.push(...refused.map((r) => ({ code: 'SUPPORT_BRIEF_CONTRADICTS_GRANT' as const, ...r })));
  }
  return out;
}

/**
 * The room map is built from `rids` alone (`room-routing.ts:buildRoutes`), so an active binding naming
 * no group, answered here or outside, is one nobody is ever heard through.
 */
function roomlessRefusals(args: VerifyBindingTargetArgs): BindingTargetRefusal[] {
  const named = (key: 'rids' | 'outsideRids') =>
    Array.isArray(args.config[key]) && (args.config[key] as unknown[]).length > 0;
  if (!args.active || named('rids') || named('outsideRids')) return [];
  return [
    {
      code: 'ROCKETCHAT_BINDING_NO_ROOM',
      path: '/rids',
      detail:
        'this Rocket.Chat binding names no group, so no message in any room would reach this project. Name the groups Forge answers in `rids`, or the groups an agent outside Forge answers in `outsideRids`; to stop listening, write the binding with `active: false`.',
    },
  ];
}

/**
 * A support group's grant names deploy targets by the project's own deploy bindings (REQ-75 r5
 * BC-27): one that is not an active Coolify binding of this project is refused by name at bind, so
 * a grant never names what nobody can deploy. A group an outside bot answered joins the master's voice
 * only through its switch (REQ-77 BC-16).
 */
export async function verifySupportGrant(
  args: VerifyBindingTargetArgs,
): Promise<BindingTargetRefusal[]> {
  const roomless = roomlessRefusals(args);
  if (roomless.length > 0) return roomless;
  const twice = await answeredTwiceRefusals(args);
  if (twice.length > 0) return twice;
  const voiced = await masterVoiceRefusals(args);
  if (voiced.length > 0) return voiced;
  const switching = await switchRefusals(args);
  if (switching.length > 0) return switching;
  const contradicting = await briefRefusals(args);
  if (contradicting.length > 0) return contradicting;
  type Granting = { grants?: { deployTargets?: string[] } } | undefined;
  const block = args.config.masterVoice ? 'masterVoice' : 'support';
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

// Proposing a change its asker agrees to (REQ-75 BC-13, BC-14; ISS-845): a fix through the product
// API, a filing of Feedback, or a build, a deploy or a host command. Core records the proposal and
// posts nothing: the session asks the person in its own words, and what becomes of it once they
// answer is `fixes.ts:agreeTo`'s. The owner is never asked about his own request (ISS-915): the
// session cites it with agree at once.

import { SUPPORT_FIX_TTL_MS } from '@forge/contracts/support';
import {
  planSupportCall,
  type SupportCallArgs,
  supportApisOf,
} from '../integrations/support-api/index.js';
import { type RequestConsent, requestIsConsent } from './confirm-role.js';
import { actsWords } from './deciders.js';
import { grantsOf, isNamedOwner, supportConfigOf } from './grants.js';
import { namedProject } from './ops-scope.js';
import { knownThread, threadUnknown } from './outcome.js';
import { recordIsApproval } from './owner-approves.js';
import type { RecordRequest } from './record.js';
import { picturesNamed } from './record-pictures.js';
import { type Refusal, refusalOf } from './refusals.js';
import { mintConfirmCode } from './rules.js';
import { insertAction, insertFix, type ProposalRow, type RoomRow, threadMembers } from './store.js';
import { noteInThread } from './thread.js';
import { latestMessageOf } from './thread-messages.js';

/** What the session is handed for a proposal: its handle, whom it waits on, and until when. */
export interface Proposed {
  pending: true;
  proposal: string;
  waitsOn: string;
  expiresAt: string;
  next: string;
  /** The asker's own request, by message id, where it already is their agreement: cite it (ISS-1106). */
  message?: string;
}

export type ProposeOutcome = { ok: true; value: Proposed } | { ok: false; refusals: Refusal[] };

type Member = { key: string; label: string | null };

/** The thread's member a change waits on: `asker` when named, else the thread's first writer. */
export async function askerOf(
  room: RoomRow,
  thread: string,
  asker: string | undefined,
): Promise<{ ok: true; asker: Member } | { ok: false; refusals: Refusal[] }> {
  const members = await threadMembers(room.id, thread);
  if (members.length === 0) {
    return {
      ok: false,
      refusals: [
        refusalOf(
          'SUPPORT_THREAD_UNKNOWN',
          '/thread',
          `no member has written in thread ${thread} of this group`,
        ),
      ],
    };
  }
  const found = asker === undefined ? members[0] : members.find((m) => m.key === asker);
  if (found) return { ok: true, asker: found };
  return {
    ok: false,
    refusals: [
      refusalOf(
        'SUPPORT_ASKER_NOT_IN_THREAD',
        '/asker',
        `account ${asker} has not written in this thread; the asker is one of ${members.map((m) => `${m.key} (${m.label ?? 'no name'})`).join(', ')}`,
      ),
    ],
  };
}

/**
 * Put a change before its asker: a handle minted and the proposal recorded, nothing posted. The
 * session asks in its own words; nothing happens until it cites the person's agreeing message
 * (`agreeTo`); unanswered, it expires (`expireSupportFixes`).
 */
export async function offerChange(input: {
  room: RoomRow;
  thread: string;
  asker: Member;
  /**
   * A fix names its granted tool; a filing names none; a build, a deploy and a host change wait on
   * the room's confirmers rather than on the asker (`waitsOn`).
   */
  change: { kind: 'fix'; tool: string } | { kind: 'filing' | 'build' | 'deploy' | 'command' };
  /** Who agrees, as the session is told it; the asker when absent. */
  waitsOn?: string;
  args: Record<string, unknown>;
  master?: { declaredBy: string; askMessage: string };
}): Promise<ProposeOutcome> {
  const { room, asker } = input;
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  const now = new Date();
  let fix: ProposalRow | null = null;
  for (let attempt = 0; attempt < 5 && !fix; attempt++) {
    fix = await insertFix({
      roomId: room.id,
      projectId: room.projectId,
      thread: input.thread,
      kind: input.change.kind,
      tool: input.change.kind === 'fix' ? input.change.tool : null,
      args: input.args,
      ...(input.master
        ? { declaredByProjectId: input.master.declaredBy, askMessage: input.master.askMessage }
        : {}),
      askerKey: asker.key,
      askerLabel: asker.label,
      code: mintConfirmCode(),
      createdAt: now,
      expiresAt: new Date(now.getTime() + SUPPORT_FIX_TTL_MS),
    });
  }
  if (!fix) throw new Error('support: five handles in a row were taken; no change was proposed');
  const waitsOn = input.waitsOn ?? `@${asker.label ?? asker.key}`;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread: input.thread,
    kind: 'fix_proposed',
    actorKind: 'session',
    tool: fix.tool,
    input: input.args,
    output: {
      code: fix.code,
      asker: asker.key,
      expiresAt: fix.expiresAt.toISOString(),
      ...(input.master
        ? { askMessage: input.master.askMessage, declaredBy: input.master.declaredBy, by: 'master' }
        : {}),
    },
    proposalId: fix.id,
  });
  await noteInThread(
    conversationId,
    `Proposed: ${changeName(fix)}, waiting on ${waitsOn} to agree (${fix.code}).`,
  );
  const consent = await ownRequestConsents(room, fix, asker);
  // the request is cited by its id, which a session restarted since it was written was never handed
  const request = consent ? await latestMessageOf(room.id, input.thread, asker.key) : null;
  return {
    ok: true,
    value: {
      pending: true,
      proposal: fix.code,
      waitsOn,
      expiresAt: fix.expiresAt.toISOString(),
      next: nextStep(fix, asker, waitsOn, consent, request, input.master ? room.rid : null),
      ...(request ? { message: request } : {}),
    },
  };
}

/** What the session does next: cite the asker's own request at once where it consents, else ask. */
function nextStep(
  fix: ProposalRow,
  asker: { key: string; label: string | null },
  waitsOn: string,
  consent: RequestConsent | null,
  request: string | null,
  masterRid: string | null,
): string {
  const agree = (message: string, decline: boolean) =>
    masterRid
      ? `POST projects/<your projectId>/support/master-fixes/agree { rid: "${masterRid}", thread, proposal: "${fix.code}", message: ${message}${decline ? ', decision?: "decline"' : ''} }`
      : `agree { thread, proposal: "${fix.code}", message: ${message}${decline ? ', decision?: "decline"' : ''} }`;
  if (!consent) {
    return `Nothing was posted. Ask ${waitsOn} in your own words, in this thread. When they answer, call ${agree('<their message id>', true)}.`;
  }
  // a decider's agreement comes from a ruling of the project: the session is told which (ISS-1042)
  const why =
    consent.by === 'decider'
      ? `the project's ruling [knowledge:${consent.ruling}] names them the one who decides ${actsWords([fix.kind])}, so their own request is their agreement`
      : consent.by === 'asker'
        ? 'no ruling of the project names who decides a filing, so their own request is their agreement'
        : 'in this room their own request is their agreement';
  const cite = request ? `"${request}"` : '<the id of their message asking for it>';
  return `Nothing was posted. @${asker.label ?? asker.key} asked for this themselves, and ${why}: call ${agree(cite, false)} now, and ask them nothing.`;
}

/**
 * Whether the asker's own request will be their agreement to this proposal: an asker the room lets
 * confirm (ISS-953), the owner the binding names asking for a filing (ISS-954), or the member the
 * project's rulings name as the one who decides this act (ISS-1042).
 */
async function ownRequestConsents(
  room: RoomRow,
  fix: ProposalRow,
  asker: { key: string; label: string | null },
): Promise<RequestConsent | null> {
  const grants = grantsOf(await supportConfigOf(room));
  if (fix.kind === 'filing' && isNamedOwner(grants, asker.key)) return { by: 'confirmer' };
  return requestIsConsent(
    room,
    grants,
    asker,
    fix.kind,
    (fix.args as { project?: string } | null)?.project,
    fix.declaredByProjectId ?? undefined,
  );
}

export async function proposeFix(input: {
  room: RoomRow;
  thread: string;
  tool: string;
  args: SupportCallArgs;
  asker: string;
  master?: { declaredBy: string; askMessage: string; waitsOn: string };
}): Promise<ProposeOutcome> {
  const { room } = input;
  const asked = await askerOf(room, input.thread, input.asker);
  if (!asked.ok) return asked;
  const apis = await supportApisOf(input.master?.declaredBy ?? room.projectId);
  if (apis.bindings.length === 0) {
    return {
      ok: false,
      refusals: [
        refusalOf(
          'SUPPORT_TOOLS_UNBOUND',
          '/tool',
          'this project grants its support session no tools: bind a support-api integration first',
        ),
      ],
    };
  }
  const planned = planSupportCall({ apis, name: input.tool, kind: 'fix', args: input.args });
  if ('refusal' in planned) {
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: null,
      thread: input.thread,
      kind: 'refused',
      actorKind: 'session',
      tool: input.tool,
      input: input.args,
      output: planned.refusal,
    });
    return {
      ok: false,
      refusals: [refusalOf(planned.refusal.code, '/tool', planned.refusal.detail)],
    };
  }
  return offerChange({
    room,
    thread: input.thread,
    asker: asked.asker,
    change: { kind: 'fix', tool: planned.plan.tool.name },
    args: input.args,
    ...(input.master
      ? {
          master: { declaredBy: input.master.declaredBy, askMessage: input.master.askMessage },
          waitsOn: input.master.waitsOn,
        }
      : {}),
  });
}

/**
 * Record what needs code as Feedback, once its asker agrees (REQ-75 BC-14; REQ-30 BC-4): nothing is
 * filed until the session cites the asker's agreeing message; unanswered, it expires as a fix does.
 */
export async function proposeRecord(
  room: RoomRow,
  input: RecordRequest & { asker?: string | undefined },
): Promise<ProposeOutcome> {
  const asked = await askerOf(room, input.thread, input.asker);
  if (!asked.ok) return asked;
  // the owner's word in a thread holding an open item approves it, never files a new one (ISS-1243)
  const approval = await recordIsApproval(room, {
    thread: input.thread,
    asker: asked.asker.key,
    separate: input.separate,
  });
  if (approval) return approval;
  // a project outside the agent's set is refused now, before the asker is asked anything (ISS-874)
  const target = await namedProject(room, input.project);
  if (!target.ok) return target;
  // each picture named as evidence is one of the thread's, and none sat beside a secret (ISS-1327)
  const { faults } = await picturesNamed(room.id, input.thread, input.pictures ?? []);
  if (faults.length > 0) {
    return {
      ok: false,
      refusals: faults.map((f) =>
        refusalOf(f.code, `/pictures/${f.at}`, `${f.why}; nothing was proposed`),
      ),
    };
  }
  const { asker: _asker, ...request } = input;
  return offerChange({
    room,
    thread: input.thread,
    asker: asked.asker,
    change: { kind: 'filing' },
    args: request,
  });
}

/** What did not happen to a change nobody agreed to, as the session is told it. */
export const nothingDone = (fix: Pick<ProposalRow, 'kind'>) =>
  fix.kind === 'filing'
    ? 'Nothing was recorded.'
    : fix.kind === 'deploy'
      ? 'Nothing was deployed.'
      : fix.kind === 'build'
        ? 'Nothing was pushed.'
        : 'Nothing was run.';

/** What a change is, in the words the thread and the session are told. */
export function changeName(fix: Pick<ProposalRow, 'kind' | 'tool' | 'args'>): string {
  if (fix.kind === 'fix') return `the fix ${fix.tool}`;
  const args = (fix.args ?? {}) as Record<string, unknown>;
  if (fix.kind === 'command')
    return `the command \`${String(args.command)}\` on ${String(args.host)}`;
  if (fix.kind === 'deploy') return `the deploy of ${String(args.label ?? args.target)}`;
  if (fix.kind === 'build') return `the build of ${String(args.branch)}`;
  return `the filing "${String((fix.args as { title?: unknown } | null)?.title ?? '')}"`;
}

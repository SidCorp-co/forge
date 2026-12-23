// A change's life (REQ-75 BC-13, BC-14; ISS-845): the session proposes one, naming who asked — a fix
// through the product API, a filing of Feedback, or a build, a deploy or a host command — and asks
// that person in its own words. Their plain answer ("ok", "yes", "no", in any language) is the consent: the session
// cites the message it is in, and core checks the citation against what the chat server signed —
// who wrote it, in which thread, and that it came after the proposal — before anything runs. The
// owner's own request is his consent (ISS-915): cited, it runs the change he asked for at once. Core
// makes the call or the filing, never the session, and hands what came of it back to the session
// as the act's answer; nothing of it is posted in the room by core. A filing waits in
// `support_proposals` as kind `filing`.

import type { SupportGrants } from '@forge/contracts/support';
import {
  callGranted,
  planSupportCall,
  type SupportCallArgs,
  supportApisOf,
} from '../integrations/support-api/index.js';
import { logger } from '../lib/logger.js';
import { listProjectHeads } from '../projects/index.js';
import { runConfirmed } from './ability-run.js';
import { memberMessage } from './channel-store.js';
import {
  mayConfirmChange,
  type RequestConsent,
  requestIsConsent,
  whoConfirms,
} from './confirm-role.js';
import { deciderFor, deciderNote, decidersOfAct } from './deciders.js';
import { grantsOf, isNamedOwner, isOwner, supportConfigOf } from './grants.js';
import { knownThread, no, type Outcome, threadUnknown } from './outcome.js';
import { changeName, nothingDone } from './propose.js';
import { fileRecord, type RecordRequest } from './record.js';
import type { FiledPictures } from './record-pictures.js';
import type { Refusal } from './refusals.js';
import { limitsOf } from './rules.js';
import {
  decideFix,
  expiredPendingFixes,
  insertAction,
  type ProposalRow,
  pendingFixByCode,
  type RoomRow,
  releaseFix,
  settleFixResult,
} from './store.js';

/** The changes that wait on a confirmer the room's grant names, not on the asker (REQ-75 r5 BC-27). */
const CONFIRMER_KINDS = new Set<ProposalRow['kind']>(['build', 'deploy', 'command']);

/**
 * Whether a change waits on a confirmer rather than on its asker: a build, a deploy or a host command.
 */
const waitsOnConfirmer = (_room: RoomRow, fix: ProposalRow): boolean =>
  CONFIRMER_KINDS.has(fix.kind) || fix.declaredByProjectId !== null;

/** What an agreement came to, as the session is handed it to tell the thread in its own words. */
export type Agreed =
  | { declined: true; what: string }
  | {
      recorded: true;
      feedbackKey: string;
      created: boolean;
      /** The project the item was filed in: a followed project's slug for its record (ISS-1088). */
      project: string;
      /** What became of the thread's pictures on the item (ISS-1010); absent where it carried none. */
      pictures?: FiledPictures;
      what: string;
    }
  | { ran: boolean; what: string; result: unknown };

/**
 * The person's answer to a proposal, as the session cites it: the message `message` of thread
 * `thread`, agreeing or declining (`decision`). Refused, by name and to the session alone, when no
 * proposal waits under the handle, the message is no member's message of this room, it is in another
 * thread than the proposal's, it was written before the proposal (unless it is the asker's own
 * request and the room lets them confirm, `ownRequestOf`, or the owner's order, ISS-954), or its
 * writer may not agree to it: the owner under owner mode for any proposal (ISS-954), the asker for a
 * fix or a filing, a confirmer the room allows for a build, a deploy or a host
 * change (the asker may still decline one). The writer is the chat server's attribution of the
 * message, never what it says.
 */
export async function agreeTo(
  room: RoomRow,
  input: {
    thread: string;
    proposal: string;
    message: string;
    decision?: 'agree' | 'decline' | undefined;
  },
): Promise<Outcome<Agreed>> {
  const decision = input.decision ?? 'agree';
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  const audit = (
    kind: Parameters<typeof insertAction>[0]['kind'],
    fix: ProposalRow | null,
    writer: { key: string; label: string | null } | null,
    output: unknown,
  ) =>
    insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId,
      thread: fix?.thread ?? input.thread,
      kind,
      actorKind: writer ? 'member' : 'session',
      actorKey: writer?.key ?? null,
      actorLabel: writer?.label ?? null,
      tool: fix?.tool ?? null,
      // the audit fact: which message, cited by the session, said yes or no
      input: { proposal: input.proposal, message: input.message, decision, citedBy: 'session' },
      output,
      proposalId: fix?.id ?? null,
    });

  const fix = await pendingFixByCode(room.id, input.proposal);
  if (!fix) {
    return no(
      'SUPPORT_PROPOSAL_UNKNOWN',
      '/proposal',
      `no proposal waits under ${input.proposal} in this group: it ran, was declined or expired, or was never made. Nothing was done.`,
    );
  }
  const rulingsOf = fix.declaredByProjectId ?? undefined;
  const rulesRoom = { projectId: rulingsOf ?? room.projectId };
  const said = await memberMessage(room.id, input.message);
  if (!said) {
    return no(
      'SUPPORT_MESSAGE_UNKNOWN',
      '/message',
      `${input.message} is no member's message this group received; cite the id of the message in which the person answered. Nothing was done.`,
    );
  }
  const writer = { key: said.authorKey, label: said.author };
  if (said.thread !== fix.thread || input.thread !== fix.thread) {
    await audit('refused', fix, writer, { reason: 'another thread', messageThread: said.thread });
    return no(
      'SUPPORT_AGREEMENT_OTHER_THREAD',
      '/message',
      `${input.proposal} was proposed in thread ${fix.thread}, and message ${input.message} is in thread ${said.thread}: only an answer in the proposal's own thread counts. Nothing was done.`,
    );
  }
  // the grant as the binding holds it now: a confirmer taken off the room since the proposal agrees to nothing
  const gated = waitsOnConfirmer(room, fix);
  const config = await supportConfigOf(room);
  const grants = grantsOf(config);
  // an asker the room lets confirm consents by their own request (ISS-915, ISS-953): never asked again
  const ownRequest = await ownRequestOf(room, grants, fix, writer, decision);
  // the owner's word in the proposal's thread settles it, whoever asked; an order he gave before the
  // proposal is his agreement to it (ISS-954). The owner the binding names settles a filing; any
  // other change takes his word only under owner mode, as builds, deploys and host changes are gated.
  const ownerWord = ownerSettles(grants, fix, writer.key);
  const early = ownRequest
    ? ownRequest.by === 'decider'
      ? 'named_decider'
      : 'own_request'
    : ownerWord && decision === 'agree'
      ? 'owner_order'
      : null;
  if (!early && said.at.getTime() <= fix.createdAt.getTime()) {
    await audit('refused', fix, writer, { reason: 'before the proposal' });
    return no(
      'SUPPORT_AGREEMENT_BEFORE_PROPOSAL',
      '/message',
      `message ${input.message} was written before ${input.proposal} was proposed, so it answers something else: ask, and cite the answer that follows. Only the own request of an asker this room lets confirm (${whoConfirms(room, grants)}), or of ${await decidersOfAct(rulesRoom, fix.kind)}, counts as their agreement, and so does the owner's order in the thread (${ownerScope(grants)}). Nothing was done.`,
    );
  }
  const allowedByRoom =
    ownerWord ||
    (gated
      ? (await mayConfirmChange(room, grants, writer)) ||
        (decision === 'decline' && writer.key === fix.askerKey)
      : writer.key === fix.askerKey);
  // the member the project's rulings name as the one who decides this act (ISS-1042): their own
  // request, or their go in any words on a proposal put to them, settles it; recorded as such only
  // where nothing else lets them, so the item says the ruling was used
  const decider =
    ownRequest?.by === 'decider'
      ? ownRequest
      : allowedByRoom
        ? null
        : await deciderFor(
            room,
            fix.kind,
            writer,
            (fix.args as { project?: string } | null)?.project,
            rulingsOf,
          );
  const consent = decider ? 'named_decider' : early;
  const allowed = allowedByRoom || decider !== null;
  if (!allowed) {
    const asker = `@${fix.askerLabel ?? fix.askerKey}`;
    const who = gated
      ? whoConfirms(room, grants)
      : ownerSettles(grants, fix, grants.owner ?? null)
        ? `${asker} or the owner`
        : asker;
    await audit('refused', fix, writer, {
      reason: gated ? 'not a confirmer' : 'not the asker',
      asker: fix.askerKey,
      ...(gated ? { confirmers: grants.confirmers ?? [] } : {}),
    });
    return no(
      'SUPPORT_NOT_A_CONFIRMER',
      '/message',
      `@${writer.label ?? writer.key} wrote ${input.message}, and only ${who} can agree to ${changeName(fix)}, besides ${await decidersOfAct(rulesRoom, fix.kind)}. ${nothingDone(fix)}`,
    );
  }
  const now = new Date();
  if (fix.expiresAt.getTime() <= now.getTime()) {
    if (await decideFix(fix.id, 'expired', now)) {
      await audit('fix_expired', fix, writer, { expiredAt: fix.expiresAt.toISOString() });
    }
    return no(
      'SUPPORT_PROPOSAL_EXPIRED',
      '/proposal',
      `${changeName(fix)} (${fix.code}) expired at ${fix.expiresAt.toISOString()} before anyone agreed. ${nothingDone(fix)} Propose it again if it is still wanted.`,
    );
  }
  if (decision === 'decline') {
    if (!(await decideFix(fix.id, 'declined', now))) return gone(input.proposal);
    await audit('fix_declined', fix, writer, null);
    return {
      ok: true,
      value: { declined: true, what: `${changeName(fix)} was declined. ${nothingDone(fix)}` },
    };
  }
  // the claim: of two agreements racing, one moves the row and runs it
  if (!(await decideFix(fix.id, 'ran', now))) return gone(input.proposal);
  // the audit fact: who consented, by which message, and whether by their own request, the ruling
  // naming them decider (which one: policy input, said where it is used), or the owner's order
  await audit(
    'fix_confirmed',
    fix,
    writer,
    consent ? { consent, ...(decider ? { ruling: decider.ruling } : {}) } : null,
  );
  const settled = await settle(room, fix, conversationId, writer, config, input.message);
  if (!decider || !settled.ok) return settled;
  return {
    ok: true,
    value: {
      ...settled.value,
      what: `${settled.value.what} ${deciderNote(writer, fix.kind, decider)}`,
    },
  };
}

/** Run or file what was agreed to. */
async function settle(
  room: RoomRow,
  fix: ProposalRow,
  conversationId: string,
  writer: { key: string; label: string | null },
  config: Awaited<ReturnType<typeof supportConfigOf>>,
  agreedMessage: string,
): Promise<Outcome<Agreed>> {
  if (fix.kind === 'filing') return recordAgreed(room, fix, conversationId);
  if (CONFIRMER_KINDS.has(fix.kind)) {
    const out = await runConfirmed(room, fix, conversationId, writer);
    return { ok: true, value: { ran: out.state === 'ran', what: out.what, result: out.result } };
  }
  return runFix(room, fix, limitsOf(config).responseMaxBytes, conversationId, {
    ...writer,
    message: agreedMessage,
  });
}

/**
 * Whether the cited message is the asker's own request for this change, agreeing, from a writer the
 * room lets confirm (`confirm-role.ts:requestIsConsent`, by the id and username the chat server
 * signed): the owner under owner mode (ISS-915), a named confirmer, a member the channel record
 * confirms in a confirm role (ISS-953), or the member the project's rulings name as the one who
 * decides this act (ISS-1042). Such a message consents whenever it was written; every other writer
 * agrees only after the proposal.
 */
async function ownRequestOf(
  room: RoomRow,
  grants: SupportGrants,
  fix: ProposalRow,
  writer: { key: string; label: string | null },
  decision: 'agree' | 'decline',
): Promise<RequestConsent | null> {
  if (decision !== 'agree' || writer.key !== fix.askerKey) return null;
  return requestIsConsent(
    room,
    grants,
    writer,
    fix.kind,
    (fix.args as { project?: string } | null)?.project,
    fix.declaredByProjectId ?? undefined,
  );
}

/**
 * Whether the owner's word settles this proposal (ISS-954): the owner the binding names, by the user
 * id the chat server signed, settles a filing, which only records what was asked; any other change
 * waits on him as owner only under owner mode (REQ-77 BC-20), so a build, a deploy or a host change
 * keeps its confirmer gate.
 */
function ownerSettles(grants: SupportGrants, fix: ProposalRow, key: string | null): boolean {
  return isOwner(grants, key) || (fix.kind === 'filing' && isNamedOwner(grants, key));
}

/** Which proposals the owner's order settles in this room, as a refusal names it. */
function ownerScope(grants: SupportGrants): string {
  if (grants.abilities.includes('owner_mode')) return 'any proposal, under owner mode';
  return grants.owner
    ? 'a filing, from the owner this room names'
    : 'none: this room names no owner';
}

const gone = (proposal: string): Outcome<never> =>
  no(
    'SUPPORT_PROPOSAL_UNKNOWN',
    '/proposal',
    `${proposal} was settled by another answer a moment ago; nothing more was done.`,
  );

/**
 * A filing its asker agreed to: filed now in the project its record names, and the key and that
 * project handed to the session, which may not read that project's feedback itself (ISS-1088). A
 * filing that cannot be recorded, refused or broken on the way, hands the proposal back to pending
 * and is refused SUPPORT_RECORD_NOT_FILED, naming what was wrong and what to do: a filing is keyed
 * by its thread and title, so agreeing again never files it twice.
 */
async function recordAgreed(
  room: RoomRow,
  fix: ProposalRow,
  conversationId: string,
): Promise<Outcome<Agreed>> {
  const filed = await fileRecord(room, {
    ...(fix.args as RecordRequest),
    reporter: { key: fix.askerKey, label: fix.askerLabel },
  }).catch((err: unknown): Outcome<never> => {
    logger.error({ err, roomId: room.id, code: fix.code }, 'support: an agreed filing threw');
    const why = err instanceof Error ? err.message : String(err);
    return no(
      'SUPPORT_REFUSED',
      '/proposal',
      `Forge broke while filing it (${why}); agree again citing the same answer, and if it breaks again send it to forge with route`,
    );
  });
  if (!filed.ok) return notFiled(room, fix, conversationId, filed.refusals);
  await settleFixResult(fix.id, 'ran', { feedbackKey: filed.value.feedbackKey });
  const { pictures, project, feedbackKey } = filed.value;
  return {
    ok: true,
    value: {
      recorded: true,
      feedbackKey,
      created: filed.value.created,
      project,
      ...(pictures ? { pictures } : {}),
      what: `${changeName(fix)} was recorded as ${feedbackKey} in ${project}${picturesLine(pictures)}. You are told once its result is final. Acknowledge the asker's message with support.react and post nothing now; the one message to the person comes with the result.`,
    },
  };
}

/** An agreed filing that was not recorded: the proposal stands again, and the refusal says why. */
async function notFiled(
  room: RoomRow,
  fix: ProposalRow,
  conversationId: string,
  refusals: readonly Refusal[],
): Promise<Outcome<Agreed>> {
  const detail = refusals.map((r) => `${r.code}: ${r.detail}`).join('; ');
  const standing = await releaseFix(fix.id);
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread: fix.thread,
    kind: 'fix_failed',
    actorKind: 'core',
    tool: fix.tool,
    input: fix.args,
    output: { refused: detail, standing: standing !== null },
    proposalId: fix.id,
  });
  const next = standing
    ? `${fix.code} still stands until ${fix.expiresAt.toISOString()}: once that is put right, cite the person's answer again with agree; never ask them again.`
    : `${fix.code} no longer stands; propose it again if it is still wanted.`;
  return no(
    'SUPPORT_RECORD_NOT_FILED',
    '/proposal',
    `${changeName(fix)} was not recorded: ${detail}. Nothing was filed and nothing was posted. ${next}`,
  );
}

/** What the session is told of the thread's pictures on a filing (ISS-1010). */
function picturesLine(pictures: FiledPictures | undefined): string {
  if (!pictures) return '';
  const missed = pictures.notAttached.map(
    (p) => `${p.n === null ? 'the pictures' : `picture ${p.n}`} of ${p.message}: ${p.why}`,
  );
  return `, with ${pictures.attached} of the pictures you named attached${missed.length ? ` (not attached: ${missed.join('; ')})` : ''}`;
}

async function runFix(
  room: RoomRow,
  fix: ProposalRow,
  maxBytes: number,
  conversationId: string,
  agreedBy: { key: string; label: string | null; message: string },
): Promise<Outcome<Agreed>> {
  const apis = await supportApisOf(fix.declaredByProjectId ?? room.projectId);
  const args = (fix.args ?? {}) as SupportCallArgs;
  const granted = apis.bindings.length > 0;
  const planned =
    granted && fix.tool ? planSupportCall({ apis, name: fix.tool, kind: 'fix', args }) : null;
  if (!granted || !planned || 'refusal' in planned) {
    // the grant changed between the proposal and the agreement: refused now, by the grant as it stands
    const detail = !granted
      ? 'this project no longer grants its support session tools'
      : planned && 'refusal' in planned
        ? planned.refusal.detail
        : 'not callable';
    await settleFixResult(fix.id, 'failed', { refused: detail });
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId,
      thread: fix.thread,
      kind: 'fix_failed',
      actorKind: 'core',
      tool: fix.tool,
      input: args,
      output: { refused: detail },
      proposalId: fix.id,
    });
    return {
      ok: true,
      value: { ran: false, what: `${changeName(fix)} was not run: ${detail}.`, result: null },
    };
  }
  // sent with the credential of the binding that grants the tool, and no other's
  const called = await callGranted({
    plan: planned.plan,
    config: planned.api.config,
    headers: planned.api.headers,
    maxBytes,
  });
  const result =
    'result' in called
      ? called.result
      : { status: 0, ok: false, body: called.refusal.detail, truncated: false, durationMs: 0 };
  await settleFixResult(fix.id, result.ok ? 'ran' : 'failed', result);
  const record = await masterRecordOf(fix, agreedBy);
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread: fix.thread,
    kind: result.ok ? 'fix_ran' : 'fix_failed',
    actorKind: 'core',
    tool: fix.tool,
    input: args,
    output: record ? { ...result, record } : result,
    proposalId: fix.id,
  });
  const what = result.ok
    ? `${changeName(fix)} ran: ${planned.plan.tool.summary} answered ${result.status}.`
    : result.status === 0
      ? `${changeName(fix)} did not go through: ${planned.plan.tool.summary} could not be reached. Nothing else was tried.`
      : `${changeName(fix)} did not go through: ${planned.plan.tool.summary} answered ${result.status}. Nothing else was tried.`;
  return { ok: true, value: { ran: result.ok, what, result } };
}

async function masterRecordOf(
  fix: ProposalRow,
  agreedBy: { key: string; label: string | null; message: string },
) {
  if (!fix.declaredByProjectId) return null;
  const [head] = await listProjectHeads([fix.declaredByProjectId]);
  return {
    project: head?.slug ?? fix.declaredByProjectId,
    askedBy: fix.askerLabel ?? fix.askerKey,
    askedByKey: fix.askerKey,
    askMessage: fix.askMessage,
    agreedBy: agreedBy.label ?? agreedBy.key,
    agreedByKey: agreedBy.key,
    agreedMessage: agreedBy.message,
  };
}

/**
 * Expire every pending proposal past its time (a process timer), recorded and posted nowhere: the
 * session that asked learns it when it cites an answer, and asks again if it is still wanted.
 */
export async function expireSupportFixes(): Promise<void> {
  const now = new Date();
  for (const fix of await expiredPendingFixes(now)) {
    if (!(await decideFix(fix.id, 'expired', now))) continue;
    await insertAction({
      roomId: fix.roomId,
      projectId: fix.projectId,
      conversationId: null,
      thread: fix.thread,
      kind: 'fix_expired',
      actorKind: 'core',
      tool: fix.tool,
      proposalId: fix.id,
    });
  }
}

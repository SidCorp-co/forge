// The session's acts, each behind the check that the caller is the room's own session: the one
// function both doors (REST and the `forge_support` tool) call, so neither re-implements a rule. A
// support group's acts and an operations room's (`ops-acts.ts`) share the reply and thread reads;
// each kind's own acts are refused in the other's room by name.

import type { IssueStatus } from '@forge/contracts/issue-machine';
import type {
  SupportApproveRequest,
  SupportDecideRequest,
  SupportOwnerActRequest,
  SupportOwnerConsentRequest,
  SupportOwnerSignInRequest,
  SupportPromiseRequest,
  SupportRecordKind,
  SupportSecretLinkRequest,
} from '@forge/contracts/support';
import type {
  ChannelRole,
  ChannelRoute,
  SupportAnswerQuestionRequest,
  SupportForgeActRequest,
  SupportReleaseDecisionRequest,
  SupportRuleRequest,
} from '@forge/contracts/support-channel';
import { OPERATIONS_ACTIONS } from '@forge/contracts/support-operations';
import type {
  SupportAuditRequest,
  SupportDraftCheckRequest,
} from '@forge/contracts/support-reply-audit';
import type { SupportTechnicalRequest } from '@forge/contracts/support-technical';
import type { SupportCallArgs } from '../integrations/support-api/index.js';
import { isRefusal } from '../lib/refusal.js';
import {
  moveIssue,
  proposeBuild,
  proposeDeploy,
  readDeployment,
  runCommand,
} from './ability-acts.js';
import { sessionCaller } from './access.js';
import { deniedActRefusal } from './act-deny.js';
import { hintOf } from './act-hint.js';
import { askerFacts } from './asker-read.js';
import { announce, inferMember, noteCommonIssue, routeNeed } from './channel.js';
import { ruleFromMessage } from './channel-notebook.js';
import { sessionChannelView } from './channel-read.js';
import { type CheckMaster, checkResult } from './checks.js';
import { type DataReadActInput, dataReadAct } from './data-read-act.js';
import { settleLatency } from './delivery.js';
import { draftCheck } from './draft-check.js';
import { type FileTextActInput, fileAct } from './file-text.js';
import type { AttachFileActInput } from './files.js';
import { agreeTo } from './fixes.js';
import { abilityRefusal, grantsOf, supportConfigOf } from './grants.js';
import { type HoldsActInput, holdsAct } from './holds-act.js';
import { readOrListImages } from './images.js';
import type { KeepMovingActInput } from './keep-moving.js';
import { endLastResortWait } from './last-resort.js';
import { noteReleaseRead } from './live-claims.js';
import { liveWorkAct, type SystemActInput } from './live-work-act.js';
import { type LookActInput, lookAct } from './look-act.js';
import { masterCheckRoom } from './master-check.js';
import { imageRefusalForMaster, rulingRefusalForMaster } from './master-ruling.js';
import { recordNotGranted } from './not-granted.js';
import { type OperationsActInput, type OpsOutcome, operationsAct } from './ops-acts.js';
import { runRead } from './ops-read.js';
import { no } from './outcome.js';
import { isOwnAct, type OwnActInput, ownAct } from './own-acts.js';
import { ownerAct } from './owner-act.js';
import { attachApproval } from './owner-approves.js';
import { askOwner } from './owner-ask.js';
import { ownerConsent } from './owner-consent.js';
import { ownerForgeAct } from './owner-forge-act.js';
import { settleOwnerWait } from './owner-settle.js';
import { startOwnerSignIn } from './owner-sign-in.js';
import { readProjectFacts } from './project-read.js';
import { makePromise } from './promise.js';
import { proposeFix, proposeRecord } from './propose.js';
import { answerHandedQuestion } from './question-task.js';
import { type ReactActInput, reactAct } from './react-act.js';
import { receiverActOf } from './receiver-act.js';
import { type ReferenceActInput, referenceAct } from './reference-acts.js';
import { decideReleaseFromMessage } from './release-decision.js';
import { type RenderActInput, renderAct } from './render-act.js';
import { auditReply } from './reply-audit/audit.js';
import { roomGuideOf } from './room-guide.js';
import { searchProjectRecords } from './room-search.js';
import { decideRouting } from './routing.js';
import { search } from './search.js';
import { secretLink } from './secret-link.js';
import { listTools, readThread, reply, runDiagnose, staySilent } from './service.js';
import { SHARED_ACTS } from './shared-acts.js';
import { type SheetActInput, sheetAct } from './sheet-act.js';
import { linkMember } from './speaker-link.js';
import type { RoomRow } from './store.js';
import { raiseTechnical } from './technical-channel.js';
import { withStanding } from './thread-standing.js';
import { noteSessionAct } from './turn-acts.js';
import { turnOfRequest } from './turn-of-act.js';

export interface SupportCaller {
  userId: string;
  tokenId: string | null | undefined;
  projectId: string;
}

type ToolCall = { thread: string; tool: string; args?: SupportCallArgs | undefined };

export type SupportActInput =
  | OperationsActInput
  | {
      action: 'search';
      query: string;
      project?: string | undefined;
      in?: 'rooms' | 'cases' | undefined;
    }
  | {
      action: 'thread';
      thread: string;
      room?: string | undefined;
      lines?: number | undefined;
    }
  | { action: 'tools' }
  | { action: 'reply'; thread: string; text: string; why?: string | undefined }
  | { action: 'silent'; thread: string; message?: string | undefined; reason: string }
  | ({ action: 'decide' } & SupportDecideRequest)
  | ({ action: 'approve' } & SupportApproveRequest)
  | ({ action: 'run' } & ToolCall)
  | ({ action: 'propose_fix'; asker: string } & ToolCall)
  | {
      action: 'record';
      thread: string;
      kind: SupportRecordKind;
      title: string;
      summary: string;
      whereSeen?: string | undefined;
      asker?: string | undefined;
      project?: string | undefined;
      separate?: true | undefined;
      pictures?: { message: string; n?: number | undefined }[] | undefined;
    }
  | {
      action: 'move_issue';
      thread: string;
      message: string;
      issue: string;
      project?: string | undefined;
      to: IssueStatus;
      reason?: string | undefined;
      voidQuestions?: string | undefined;
    }
  | { action: 'build'; thread: string; branch: string; title: string; summary: string }
  | { action: 'deploy'; thread: string; target: string }
  | { action: 'deployment'; target: string }
  | { action: 'project'; project?: string | undefined }
  | { action: 'command'; thread: string; host: string; command: string }
  | { action: 'channel' }
  | {
      action: 'member';
      member: string;
      roles: ChannelRole[];
      askFor?: string | undefined;
      address?: string | undefined;
      message: string;
      thread?: string | undefined;
    }
  | ({ action: 'rule' } & SupportRuleRequest)
  | {
      action: 'common_issue';
      threads: string[];
      question: string;
      answer: string;
      feedback?: string | undefined;
    }
  | {
      action: 'route';
      thread: string;
      to: ChannelRoute;
      member?: string | undefined;
      title?: string | undefined;
      text: string;
    }
  | { action: 'announce'; text: string }
  | {
      action: 'ask_owner';
      thread: string;
      question: string;
      record?: string | undefined;
      forgeQuestion?: string | undefined;
      case?: string | undefined;
    }
  | ({ action: 'answer_question' } & SupportAnswerQuestionRequest)
  | {
      action: 'check_result';
      check: string;
      finding: string | null;
      direct?: { to: string; text: string }[] | undefined;
    }
  | {
      action: 'agree';
      thread: string;
      proposal: string;
      message: string;
      decision?: 'agree' | 'decline' | undefined;
    }
  | { action: 'link'; thread: string; member: string }
  | {
      action: 'image';
      message?: string | undefined;
      n?: number | undefined;
      thread?: string | undefined;
    }
  | ({ action: 'secret_link' } & SupportSecretLinkRequest)
  | ({ action: 'promise' } & SupportPromiseRequest)
  | ({ action: 'owner_consent' } & SupportOwnerConsentRequest)
  | ({ action: 'owner_act' } & SupportOwnerActRequest)
  | ({ action: 'owner_sign_in' } & SupportOwnerSignInRequest)
  | ({ action: 'release_decision' } & SupportReleaseDecisionRequest)
  | { action: 'asker'; thread: string; message: string }
  | { action: 'guide' }
  | ({ action: 'technical' } & SupportTechnicalRequest)
  | ({ action: 'audit' } & SupportAuditRequest)
  | ({ action: 'owner_forge_act' } & SupportForgeActRequest)
  | ReferenceActInput
  | OwnActInput
  | LookActInput
  | ReactActInput
  | RenderActInput
  | AttachFileActInput
  | FileTextActInput
  | SheetActInput
  | DataReadActInput
  | HoldsActInput
  | ({ action: 'draft_check' } & SupportDraftCheckRequest)
  | KeepMovingActInput
  | SystemActInput
  | {
      action: 'read';
      name: string;
      args?: Record<string, string | number> | undefined;
      thread?: string | undefined;
      check?: string | undefined;
    };

/**
 * One act of a room's session. `rid` names the group a channel agent acts in where the act names no
 * thread or message of it (REQ-77); a session answering one group never needs it.
 */
export async function supportAct(
  caller: SupportCaller,
  input: SupportActInput,
  where: { rid?: string | undefined } = {},
): Promise<OpsOutcome<unknown>> {
  const received = await receiverActOf(caller, input);
  if (received) return received;
  const { room, master } = await roomOfCaller(caller, input, where.rid);
  // any act, a read or a refused one included, shows the turn did something (ISS-1007)
  if (room.sessionId) noteSessionAct(room.sessionId);
  // the turn the act is in: its own row, since the session holds one token across turns (ISS-1202)
  const { turnId } = await turnOfRequest();
  // an act the project keeps from its room agents goes to its technical channel instead (ISS-1243)
  const denied = await deniedActRefusal(room, input);
  if (denied) return denied;
  const out = isOperation(input)
    ? await operationsAct(room, input)
    : room.kind === 'support' || SHARED_ACTS.has(input.action)
      ? await act(room, input, turnId, master)
      : no(
          'SUPPORT_NOT_A_SUPPORT_ROOM',
          '/action',
          `${input.action} is a support group's act, and this room is an operations room: its acts are ${OPERATION_ACTIONS.join(', ')}, reply and thread`,
        );
  // a release read is what a claim of what is live is held to, in this turn alone (ISS-1123)
  if (out.ok) await noteReleaseRead(room, turnId, input);
  // a refusal, an ungranted ability's included, is the session's to read and say in its own words:
  // core posts nothing in the room (ISS-845), and records the ungranted one (BC-28); a read records
  // every refusal of its own (`ops-read.ts`)
  if (!out.ok && 'thread' in input && input.action !== 'read' && input.thread) {
    await recordNotGranted(room, input.thread, input.action, out);
  }
  // the session's first post in a thread answers every message of it the session had been handed,
  // and ends the wait a last-resort line told the thread of (ISS-977)
  if (out.ok && 'thread' in input && input.thread && POSTS.has(input.action)) {
    await settleLatency(room.id, input.thread, new Date());
    await endLastResortWait(room, input.thread);
    return withStanding(room.id, input.thread, out);
  }
  return out;
}

async function roomOfCaller(
  caller: SupportCaller,
  input: SupportActInput,
  rid: string | undefined,
): Promise<{ room: RoomRow; master?: CheckMaster }> {
  try {
    return { room: await sessionCaller(caller, hintOf(input, rid)) };
  } catch (err) {
    if (!isRefusal(err, 'SUPPORT_NOT_THE_ROOM_SESSION')) throw err;
    if (input.action === 'image') throw await imageRefusalForMaster(err, caller.projectId, input);
    if (input.action !== 'check_result') throw rulingRefusalForMaster(err, caller.projectId, input);
    const held = await masterCheckRoom(caller, input.check);
    if (held) return { room: held, master: caller };
    throw err;
  }
}

/** The acts that post in the thread they name: each posts the session's own words. */
const POSTS = new Set<SupportActInput['action']>(['reply', 'route', 'ask_owner']);

const OPERATION_ACTIONS: readonly string[] = OPERATIONS_ACTIONS;
const isOperation = (input: SupportActInput): input is OperationsActInput =>
  OPERATION_ACTIONS.includes(input.action);

const ownerSignIn = (room: RoomRow, input: { thread: string; product?: string | undefined }) =>
  startOwnerSignIn(room, {
    thread: input.thread,
    ...(input.product !== undefined ? { product: input.product } : {}),
  });

type SupportOnlyInput = Exclude<SupportActInput, OperationsActInput>;

/** An act's request: its input without the `action` that routed it. */
function requestOf<T extends { action: string }>(input: T): Omit<T, 'action'> {
  const { action: _, ...request } = input;
  return request;
}

async function act(
  room: RoomRow,
  input: SupportOnlyInput,
  turn: string | null | undefined,
  master?: CheckMaster,
): Promise<OpsOutcome<unknown>> {
  if (isOwnAct(input)) return ownAct(room, input);
  switch (input.action) {
    case 'search':
      return input.in
        ? searchProjectRecords(room, input.in, input.query, input.project)
        : search(room, input.query, input.project);
    case 'thread':
      return readThread(room, input.thread, { room: input.room, lines: input.lines });
    case 'tools':
      return listTools(room);
    case 'reply':
      return reply(room, { ...input, turn });
    case 'silent':
      return staySilent(room, input);
    case 'decide': {
      const { action: _, ...request } = input;
      return decideRouting(room, request);
    }
    case 'approve': {
      const { action: _, ...request } = input;
      return attachApproval(room, request);
    }
    case 'run':
      return runDiagnose(room, { thread: input.thread, tool: input.tool, args: input.args ?? {} });
    case 'propose_fix':
      return proposeFix({
        room,
        thread: input.thread,
        tool: input.tool,
        args: input.args ?? {},
        asker: input.asker,
      });
    case 'record': {
      const refused = await abilityRefusal(
        room,
        grantsOf(await supportConfigOf(room)),
        'file_items',
      );
      if (refused) return refused;
      const { action: _, ...request } = input;
      // nothing is filed yet: the session asks, and `agree` files it on the asker's plain yes
      return proposeRecord(room, request);
    }
    case 'move_issue':
      return moveIssue(room, requestOf(input));
    case 'build':
      return proposeBuild(room, requestOf(input));
    case 'deploy':
      return proposeDeploy(room, { thread: input.thread, target: input.target });
    case 'deployment':
      return readDeployment(room, { target: input.target });
    case 'project':
      return readProjectFacts(room, input.project);
    case 'command':
      return runCommand(room, { thread: input.thread, host: input.host, command: input.command });
    case 'channel':
      return { ok: true, value: await sessionChannelView(room.projectId, room.rid) };
    case 'member': {
      const { action: _, ...request } = input;
      return inferMember(room, request);
    }
    case 'rule': {
      const { action: _, ...request } = input;
      return ruleFromMessage(room, request);
    }
    case 'common_issue': {
      const { action: _, ...request } = input;
      return noteCommonIssue(room, request);
    }
    case 'route': {
      const { action: _, ...request } = input;
      return routeNeed(room, request);
    }
    case 'announce': {
      return announce(room, { text: input.text });
    }
    case 'ask_owner': {
      const { action: _, ...request } = input;
      return askOwner(room, request);
    }
    case 'answer_question': {
      const { action: _, ...request } = input;
      // his plain message settling an ask or a case by id (ISS-1644, ISS-1686), never a handed question
      if (request.ask || request.case) return settleOwnerWait(room, request);
      return answerHandedQuestion(room, request);
    }
    case 'check_result':
      return checkResult(room, { ...requestOf(input), ...(master ? { master } : {}) });
    case 'agree': {
      const { action: _, ...request } = input;
      return agreeTo(room, request);
    }
    case 'link':
      return linkMember(room, { thread: input.thread, member: input.member });
    case 'read': {
      const { action: _, ...request } = input;
      return runRead(room, request);
    }
    case 'image':
      return readOrListImages(room, input);
    case 'secret_link': {
      const { action: _, ...request } = input;
      return secretLink(room, request);
    }
    case 'promise': {
      const { action: _, ...request } = input;
      return makePromise(room, request);
    }
    case 'owner_consent': {
      const { action: _, ...request } = input;
      return ownerConsent(room, request);
    }
    case 'owner_act': {
      const { action: _, ...request } = input;
      return ownerAct(room, request);
    }
    case 'release_decision': {
      const { action: _, ...request } = input;
      return decideReleaseFromMessage(room, request);
    }
    case 'technical': {
      const { action: _, ...request } = input;
      return raiseTechnical(room, request);
    }
    case 'audit': {
      const { action: _, ...request } = input;
      return auditReply(room, request);
    }
    case 'owner_forge_act': {
      const { action: _, ...request } = input;
      return ownerForgeAct(room, request);
    }
    case 'guide':
      return roomGuideOf(room);
    case 'asker':
      return askerFacts(room, { thread: input.thread, message: input.message });
    case 'references':
    case 'reference_add':
    case 'reference_cite':
    case 'reference_propose':
      return referenceAct(room, input);
    case 'look':
      return lookAct(room, input);
    case 'react':
      return reactAct(room, input);
    case 'render':
      return renderAct(room, input);
    case 'attach_file':
    case 'file_text':
      return fileAct(room, input);
    case 'sheet':
      return sheetAct(room, input);
    case 'data_read':
      return dataReadAct(room, input);
    case 'draft_check': {
      const { action: _, ...request } = input;
      return draftCheck(room, request);
    }
    case 'holds':
      return holdsAct(room, input);
    case 'system':
    case 'keep_moving':
      return liveWorkAct(room, input);
    case 'owner_sign_in':
      return ownerSignIn(room, input);
  }
}

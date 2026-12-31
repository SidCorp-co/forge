import { CHECKLIST_REFUSAL_CODES } from '@forge/contracts/checklists';
import {
  AUTONOMOUS_QUESTION_STATUS,
  ISSUE_DISPATCH_TERMINAL_STATUSES,
  ISSUE_MACHINE,
  type IssueTransitionRefusalCode,
  PARK_STATUSES,
} from '@forge/contracts/issue-machine';
import type { OutboxActor } from '@forge/contracts/outbox-events';
import type { QuestionAboutRequest, WaitsOnParty } from '@forge/contracts/questions';
import { releaseThroughChangeRequests } from '@forge/contracts/releases';
import type { DefectEvidence, ReopenCause } from '@forge/contracts/stalls';
import type { staleTransitionRefusal } from '@forge/contracts/state-machine';
import { eq, sql } from 'drizzle-orm';
import { type Db, db, type Tx } from '../db/client.js';
import { type IssueStatus, issues, type WaitingKind } from '../db/schema.js';
import type { WorkStep } from '../db/schema-issue-work-state.js';
import { lockXact } from '../lib/advisory-lock.js';
import { type Refusal, RefusalError } from '../lib/refusal.js';
import { type KernelExecutor, transition } from '../lifecycle/index.js';
import {
  actorAgency,
  type DeviceLite,
  kernelActorFor,
  type TransitionActor,
} from './actor-agency.js';
import { archivedAmong, archiveRefusalForTransition } from './archive.js';
import { issueChecklistRecord } from './checklist-record.js';
import { type MovedCriterion, postMovedOut, type UnmetInput, unmetLeft } from './close-in-scope.js';
import { closeRecordsVerdicts, recordCloseVerdicts } from './criteria/close-verdicts.js';
import { expireBlocksEdgesOnDrop, type UnblockedDependent } from './drop-cascade.js';
import { postDropUnblockNotices } from './drop-unblock.js';
import { afterDropUndo, type DropUndo, dropUndoVerdict } from './drop-undo.js';
import { supersedeMergeOnReopen } from './merge-record.js';
import type { ObservedMerge } from './observed-merges.js';
import {
  type AwaitedDesignRef,
  mintParkQuestion,
  needsNotApplicable,
  type ParkQuestion,
  putParkToDecider,
} from './park-question.js';
import { repointPark, repointsPark } from './park-repoint.js';
import {
  postIssueNotice,
  readJudge,
  readProjectDocument,
  settleOpenQuestions,
  voidStewardDecisionsOnMove,
  withdrawParkQuestions,
} from './ports.js';
import { moveOf, recordMove } from './record-events/kernel-records.js';
import { refuseOffRecoveryEdge } from './recovery-move.js';
import { reopenCauseOf } from './reopen-cause.js';
import { restoreClearedLanding } from './reopen-close.js';
import { aboutsItem, stallsOfMove } from './stalls.js';
import { stepAfter } from './step-after.js';
import { edgeFault, reasonFault } from './transition-faults.js';
import { type GuardCode, issueGuards, readIssueMoveFacts } from './transition-guards.js';
import {
  postLeaveComment,
  postRecoveryNotice,
  postTransitionReasonComment,
  requiresAuthoredReason,
} from './transition-reason.js';
import type { UndoAct } from './undo-guard.js';
import { readWorkState, setLeftStatus, setWorkStep } from './work-state.js';

const TERMINAL_FOR_DISPATCH = new Set<IssueStatus>(ISSUE_DISPATCH_TERMINAL_STATUSES);
const CHECKLIST_CODES = new Set<string>(CHECKLIST_REFUSAL_CODES);

const isStale = (r: Refusal): r is ReturnType<typeof staleTransitionRefusal> =>
  r.code === 'STALE_TRANSITION';

export function transitionRefused(
  code: IssueTransitionRefusalCode,
  detail: string,
  details: Record<string, unknown> = {},
): RefusalError {
  return new RefusalError([{ ...details, code, path: '', detail }], code);
}

export type TransitionIssueRow = {
  id: string;
  projectId: string;
  status: IssueStatus;
  reopenCount: number;
};

type TransitionTx = Parameters<Parameters<Db['transaction']>[0]>[0];

interface ApplyStatusTransitionOptions {
  beforeStatusWrite?: (tx: TransitionTx) => Promise<void>;
  recovery?: boolean;
  recoveringRunId?: string;
  reason?: string | undefined;
  transitionReason?: string | undefined;
  needs?: string | undefined;
  awaitsDesign?: readonly AwaitedDesignRef[] | undefined;
  awaitsMerge?: { issueId: string } | undefined;
  askedOf?: string | undefined;
  waitsOn?: WaitsOnParty | undefined;
  who?: string | undefined;
  serious?: true | undefined;
  about?: QuestionAboutRequest | undefined;
  voidQuestions?: string | undefined;
  requireNoOpenQuestions?: boolean;
  waitingKind?: WaitingKind | undefined;
  answers?: unknown;
  cause?: ReopenCause | undefined;
  evidence?: DefectEvidence | undefined;
  unmet?: readonly UnmetInput[] | undefined;
  undo?: UndoAct | undefined;
  release?: { runId: string } | undefined;
  tx?: Tx | undefined;
}

export interface StatusTransitionResult {
  id: string;
  status: IssueStatus;
  reopenCount: number;
  updatedAt: Date;
  terminal: boolean;
  // collected before the expiry ran: it cannot be re-derived, every dependent query filters expired edges out
  unblockedDependents: UnblockedDependent[];
  step: WorkStep | null;
  repointed?: { withdrawn: string[]; asked: string[] };
  movedOut?: string[];
  parkQuestion?: ParkQuestion;
}

const authorOf = (actor: TransitionActor) => (actor.type === 'user' ? actor.id : actor.ownerId);

// THE issue state-machine writer: every surface routes through here so edges, guards, the conditional UPDATE and run close cannot drift apart
export async function transitionIssueStatus(
  issue: TransitionIssueRow,
  toStatus: IssueStatus,
  actor: TransitionActor,
  options: ApplyStatusTransitionOptions = {},
): Promise<StatusTransitionResult> {
  return moveIssue(issue, toStatus, actor, options);
}

async function moveIssue(
  issue: TransitionIssueRow,
  toStatus: IssueStatus,
  actor: TransitionActor,
  options: ApplyStatusTransitionOptions,
): Promise<StatusTransitionResult> {
  const fromStatus = issue.status;
  const [archived] = await archivedAmong(db, [issue.id]);
  if (archived) throw transitionRefused('ISSUE_ARCHIVED', archived.message, { from: fromStatus });
  const work = await readWorkState(db, issue.id);
  const leftStatus = (work?.leftStatus ?? null) as IssueStatus | null;

  if (fromStatus === toStatus) {
    // naming what a park waits on, or the kind of wait it is, at the park replaces it: no status moves
    if (repointsPark(fromStatus, options)) {
      const repointed = await repointPark({
        issue,
        actor,
        options,
        step: work?.step ?? null,
        leftStatus,
      });
      return repointed.parkQuestion
        ? {
            ...repointed,
            parkQuestion: await putParkToDecider(repointed.parkQuestion, issue.projectId),
          }
        : repointed;
    }
    throw transitionRefused('NO_OP', `issue already in status ${toStatus}`, {
      status: fromStatus,
    });
  }

  if (fromStatus === 'dropped') {
    const undo = await dropUndoVerdict(db, issue, options.transitionReason, { to: toStatus });
    if ('fault' in undo)
      throw transitionRefused(undo.fault.code, undo.fault.detail, undo.fault.details);
  }
  if (options.recovery === true) refuseOffRecoveryEdge(fromStatus, toStatus);
  const recovering = options.recovery === true;
  if (!recovering) {
    const edge = edgeFault({ from: fromStatus, to: toStatus, leftStatus });
    if (edge) throw transitionRefused(edge.code, edge.detail, edge.details);
  }

  if (options.unmet?.length && toStatus !== 'closed') {
    throw transitionRefused(
      'UNMET_NOT_APPLICABLE',
      `\`unmet\` names the criteria a close did not meet and where each goes, and \`${toStatus}\` is no close. Send it on the move to \`closed\`, once the issue is met in scope.`,
      { from: fromStatus, to: toStatus },
    );
  }

  if (options.waitingKind && toStatus !== 'needs_info') {
    throw transitionRefused(
      'WAITING_KIND_NOT_APPLICABLE',
      `\`waitingKind\` is stored only for a \`needs_info\` park, and \`${toStatus}\` cannot hold it. Say what the issue is waiting for in \`reason\` instead — that is posted as a comment before the status flips and is kept.`,
      { from: fromStatus, to: toStatus, waitingKind: options.waitingKind },
    );
  }

  const caused = await reopenCauseOf(issue.id, toStatus, options);
  if ('fault' in caused) {
    throw transitionRefused(caused.fault.code, caused.fault.detail, {
      from: fromStatus,
      ...caused.fault.details,
    });
  }

  const needsRefused = needsNotApplicable({ issue, toStatus, actor, options });
  if (needsRefused) {
    throw transitionRefused('NEEDS_NOT_APPLICABLE', needsRefused, {
      from: fromStatus,
      to: toStatus,
    });
  }

  const reasonMissing = reasonFault({
    from: fromStatus,
    to: toStatus,
    recovering,
    agency: actorAgency(actor),
    transitionReason: options.transitionReason,
    waitingKind: options.waitingKind,
  });
  if (reasonMissing) {
    throw transitionRefused(reasonMissing.code, reasonMissing.detail, reasonMissing.details);
  }

  const step = await stepAfter(issue, fromStatus, toStatus, work?.step ?? null);
  const txResult = await executeTransitionWrite({
    issue,
    fromStatus,
    toStatus,
    actor,
    options,
    recovering,
    step,
    leftStatus,
    defect: caused.defect,
  });
  const terminal = TERMINAL_FOR_DISPATCH.has(toStatus);

  return {
    ...txResult.row,
    terminal,
    unblockedDependents: txResult.unblockedDependents,
    step,
    ...(txResult.movedOut.length > 0 ? { movedOut: txResult.movedOut } : {}),
    ...(txResult.parkQuestion ? { parkQuestion: txResult.parkQuestion } : {}),
  };
}

export type TransitionWriteInput = {
  issue: TransitionIssueRow;
  fromStatus: IssueStatus;
  toStatus: IssueStatus;
  actor: TransitionActor;
  options: ApplyStatusTransitionOptions;
  recovering: boolean;
  step: WorkStep | null;
  leftStatus: IssueStatus | null;
  defect?: { evidence: DefectEvidence } | null;
};

type TransitionWriteResult = {
  row: { id: string; status: IssueStatus; reopenCount: number; updatedAt: Date };
  unblockedDependents: UnblockedDependent[];
  movedOut: string[];
  parkQuestion: ParkQuestion | null;
};

async function writeWorkStateOfMove(
  tx: TransitionTx,
  input: TransitionWriteInput,
  undo: DropUndo | null,
): Promise<void> {
  const { issue, fromStatus, toStatus, step } = input;
  const enteringPark = PARK_STATUSES.includes(toStatus);
  const leavingPark = PARK_STATUSES.includes(fromStatus);
  const left = undo ? undo.leftOnPark : fromStatus;
  if (enteringPark && !leavingPark) await setLeftStatus(tx, issue.id, left);
  if (!enteringPark && leavingPark) await setLeftStatus(tx, issue.id, null);
  await setWorkStep(tx, issue.id, step, new Date(), { reportedBy: 'issue.transitioned' });
}

async function supersedeOnReopen(
  tx: Tx,
  projectId: string,
  issueId: string,
  actor: TransitionActor,
): Promise<void> {
  if (!releaseThroughChangeRequests((await readProjectDocument(projectId))?.document)) return;
  await supersedeMergeOnReopen(tx, { issueId, actor: outboxActorOf(actor) });
}

const outboxActorOf = (actor: TransitionWriteInput['actor']): OutboxActor =>
  actor.type === 'user'
    ? { type: 'user', id: actor.id, agency: actorAgency(actor) }
    : { type: 'device', id: actor.id, agency: 'agent' };

async function executeTransitionWrite(input: TransitionWriteInput): Promise<TransitionWriteResult> {
  const { issue, fromStatus, toStatus, actor, options, recovering } = input;
  const by = authorOf(actor);
  // an undone drop puts `reopen` back as it stood: it sends no work back, so it counts and supersedes nothing
  const newReopen = toStatus === 'reopen' && fromStatus !== 'dropped';
  let unblockedDependents: UnblockedDependent[] = [];
  const facts = await readIssueMoveFacts({
    issue,
    actorUserId: by,
    actorDeviceId: actor.type === 'device' ? actor.id : null,
    from: fromStatus,
    to: toStatus,
    unmet: options.unmet,
    actor: outboxActorOf(actor),
  });
  const failReturned: { note: string | null } = { note: null };
  const overrode: { note: string | null } = { note: null };
  const dropUndone: { value: DropUndo | null } = { value: null };
  const closeMoves: { moves: MovedCriterion[] } = { moves: [] };
  const closeJudge = toStatus === 'closed' ? await readJudge(issue.projectId) : null;
  let movedOut: string[] = [];
  const restoreLanding: { merge: ObservedMerge | null } = { merge: null };
  const parked: { question: ParkQuestion | null } = { question: null };
  const write = (exec: KernelExecutor) =>
    transition(exec, ISSUE_MACHINE, {
      to: toStatus,
      where: eq(issues.id, issue.id),
      expect: fromStatus,
      recovery: recovering,
      set: {
        reopenCount: newReopen ? sql`${issues.reopenCount} + 1` : issues.reopenCount,
        waitingKind: toStatus === 'needs_info' ? (options.waitingKind ?? null) : null,
        updatedAt: sql`now()`,
      } as never,
      returning: ['id', 'status', 'reopenCount', 'updatedAt'],
      reason: options.transitionReason?.trim() || options.reason || null,
      actor: kernelActorFor(actor),
      source: 'issues',
      checklist: {
        answers: options.answers,
        record: ({ tx, row, checklist }) => issueChecklistRecord(tx, checklist, row.id),
      },
      guards: issueGuards({
        issue: { id: issue.id, projectId: issue.projectId },
        leftStatus: input.leftStatus,
        agency: actorAgency(actor),
        actorUserId: by,
        facts,
        transitionReason: options.transitionReason,
        waitingKind: options.waitingKind,
        recoveringRunId: options.recoveringRunId,
        releaseRunId: options.release?.runId,
        failReturned,
        overrode,
        closeMoves,
        restoreLanding,
        undo: options.undo,
        dropUndone,
      }),
      beforeWrite: async (tx) => {
        const unread = unmetLeft(fromStatus, toStatus, facts, closeMoves.moves);
        if (unread) throw transitionRefused(unread.code, unread.detail, unread.details);
        const archiveRefusal = await archiveRefusalForTransition(tx, issue.id, toStatus);
        if (archiveRefusal) {
          throw transitionRefused('ISSUE_ARCHIVED', archiveRefusal, { to: toStatus });
        }
        await options.beforeStatusWrite?.(tx);
        if (restoreLanding.merge) {
          await restoreClearedLanding(tx, issue.id, restoreLanding.merge, outboxActorOf(actor));
        }
        if (requiresAuthoredReason(fromStatus, toStatus)) {
          await postTransitionReasonComment(
            {
              issueId: issue.id,
              authorId: by,
              fromStatus,
              toStatus,
              reason: options.transitionReason?.trim() ?? '',
              waitingKind: options.waitingKind ?? null,
            },
            tx,
          );
        }
        await postLeaveComment({ issue, fromStatus, toStatus, actor, options }, tx);
        await postRecoveryNotice({ issue, fromStatus, toStatus, actor, recovering, options }, tx);
        parked.question = await mintParkQuestion({ issue, toStatus, actor, options }, tx);
        // a move ends every steward decision on the issue before a terminal move meets its open questions: the drop is an answer to that one
        await voidStewardDecisionsOnMove(tx, {
          item: { kind: 'issue', id: issue.id },
          fromStatus,
          toStatus,
          reason: options.transitionReason?.trim() || options.reason?.trim() || null,
          by,
          actor: kernelActorFor(actor),
          source: 'issues',
        });
        const asked = await settleOpenQuestions(tx, {
          ...options,
          issueId: issue.id,
          toStatus,
          by,
          actor: kernelActorFor(actor),
        });
        if (asked) throw transitionRefused(asked.code, asked.detail, asked.details);
        // leaving the park ends what it asked, after the refusals above so a terminal move or an answer's resume still meets an open question first
        if (fromStatus === AUTONOMOUS_QUESTION_STATUS) {
          await withdrawParkQuestions(tx, {
            issueId: issue.id,
            toStatus,
            reason: options.transitionReason?.trim() || options.reason?.trim() || null,
            by,
            actor: kernelActorFor(actor),
          });
        }
      },
      afterWrite: async (tx, rows) => {
        const row = rows[0];
        if (!row) return;
        await recordMove(tx, moveOf(input, row.reopenCount, dropUndone.value));
        await writeWorkStateOfMove(tx, input, dropUndone.value);
        if (dropUndone.value) {
          await afterDropUndo(tx, issue, by, dropUndone.value, options.transitionReason);
        }
        await stallsOfMove(tx, {
          ...{ issue, fromStatus, toStatus, parkQuestion: parked.question },
          ...{ awaitsMerge: Boolean(options.awaitsMerge), aboutItem: aboutsItem(options.about) },
          defect: input.defect ?? null,
        });
        if (newReopen) await supersedeOnReopen(tx, issue.projectId, issue.id, actor);
        for (const note of [failReturned.note, overrode.note]) {
          if (note) await postIssueNotice({ issueId: issue.id, authorId: by, body: note }, tx);
        }
        if (toStatus === 'closed' && closeMoves.moves.length > 0) {
          movedOut = await postMovedOut(tx, issue.id, by, closeMoves.moves);
        }
        // the close is its builder's verdict where the project judges its own work: each traced criterion it did not move out, holding no verdict, is recorded passing at its landing; a release's close records none
        if (toStatus === 'closed' && !options.undo && closeRecordsVerdicts(closeJudge)) {
          await recordCloseVerdicts(tx, issue.id, { userId: by, agency: actorAgency(actor) });
        }
        if (toStatus === 'dropped') {
          unblockedDependents = await expireBlocksEdgesOnDrop(tx, issue.projectId, issue.id);
          await postDropUnblockNotices(tx, issue, unblockedDependents, actor);
        }
      },
    });
  // a park waiting on a design revision takes the project's workflow lock before the issue row, the order a decision takes them in, so the two cannot deadlock
  const moved = options.awaitsDesign?.length
    ? await db.transaction(async (tx) => {
        await lockXact(tx, 'workflows', issue.projectId);
        return write(tx);
      })
    : await write(options.tx ?? db);
  const lead: Refusal | undefined = moved.refusals[0];
  if (lead && isStale(lead)) {
    throw transitionRefused('STALE_TRANSITION', lead.detail, {
      from: fromStatus,
      to: toStatus,
      expected: lead.expected,
      actual: lead.actual,
    });
  }
  if (lead && CHECKLIST_CODES.has(lead.code)) throw new RefusalError(moved.refusals, lead.code);
  const refused = lead as
    | (Refusal & { code: GuardCode; details?: Record<string, unknown> })
    | undefined;
  if (refused) throw transitionRefused(refused.code, refused.detail, refused.details ?? {});
  const [row] = moved.rows;
  if (!row) {
    throw transitionRefused(
      'STALE_TRANSITION',
      `the issue was expected at \`${fromStatus}\` for the move to \`${toStatus}\`, and it was deleted first`,
      { from: fromStatus, to: toStatus, expected: fromStatus, actual: null },
    );
  }
  return {
    row: { ...row, status: row.status as IssueStatus },
    unblockedDependents,
    movedOut,
    // the park's question owed to the product decider reaches them where the project names, now that it is committed (ISS-2112)
    parkQuestion: parked.question
      ? await putParkToDecider(parked.question, issue.projectId)
      : parked.question,
  };
}

export async function applyStatusTransition(
  issue: TransitionIssueRow,
  toStatus: IssueStatus,
  device: DeviceLite,
  options: ApplyStatusTransitionOptions = {},
): Promise<StatusTransitionResult> {
  return transitionIssueStatus(issue, toStatus, { type: 'device', ...device }, options);
}

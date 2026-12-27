import { CHECKLIST_GUARD } from '@forge/contracts/checklists';
import { gateSays, projectGates, type ResolvedGate } from '@forge/contracts/gate-profiles';
import type { IssueTransitionRefusalCode } from '@forge/contracts/issue-machine';
import { ISSUE_MACHINE, type IssueGuard, PARK_STATUSES } from '@forge/contracts/issue-machine';
import type { OutboxActor } from '@forge/contracts/outbox-events';
import type { ActorAgency, ProjectPermission } from '@forge/contracts/permissions';
import {
  effectiveApprovals,
  personGateAct,
  personGatePermission,
} from '@forge/contracts/person-gates';
import { sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import type { IssueStatus, WaitingKind } from '../db/schema.js';
import { lockXact } from '../lib/advisory-lock.js';
import { gateRefusal } from '../lib/gated.js';
import type { Refusal } from '../lib/refusal.js';
import { isRefusal } from '../lib/refusal.js';
import type { Guard, GuardInput } from '../lifecycle/index.js';
import {
  actorFor,
  can,
  type PermissionFacts,
  permissionFactsOf,
  permissionRefusal,
  projectResource,
} from '../permissions/index.js';
import { refuseHeldTake } from './blocked-by.js';
import { type CallerBox, callerBoxOf } from './caller-box.js';
import {
  type CloseScopeFacts,
  inScopeGuard,
  type MovedCriterion,
  readCloseScopeFacts,
  type UnmetInput,
} from './close-in-scope.js';
import { awaitingReleaseNoCriteriaFault } from './close-live-unmet.js';
import { designDeliveredGuard, readDesignDelivery } from './design-delivered-guard.js';
import { designCheckOf } from './design-record.js';
import { type DropUndo, dropUndoVerdict } from './drop-undo.js';
import {
  asksFailReturn,
  type FailReturnFacts,
  failReturnFault,
  failReturnNote,
  readFailReturn,
} from './fail-return.js';
import { filingReleasedGuard } from './filing-close-guard.js';
import type { IssueGates } from './gates.js';
import { mergeNotRecorded } from './merged-at.js';
import {
  closeRouteFrom,
  isOpsDelivery,
  opsDeliveryGuard,
  readOpsDelivery,
} from './ops-delivery.js';
import type { ObservedMerge } from './observed-merges.js';
import { filingAnsweredBy, type OwedFiling } from './owed-merges.js';
import { type MoveEntryFacts, moveEntryRefusal, readMoveEntryFacts } from './pattern-entry.js';
import type { CatalogReading } from './pattern-rules.js';
import { catalogOf, patternReleaseRefusal } from './patterns.js';
import { readProjectDocument } from './ports.js';
import { releaseClaimRefusal } from './release-claim-guard.js';
import { readClearedLanding, reopenPassFault, withPassRoute } from './reopen-close.js';
import {
  callerHolds,
  holderSentence,
  holderShown,
  type RunHolder,
  runHoldersOf,
} from './run-holder.js';
import { isBlankPlan } from './transition-evidence.js';
import { claimDoor, edgeFault, quote } from './transition-faults.js';
import { type UndoAct, undoFault, undoNote } from './undo-guard.js';
import { issueHolder } from './work-state.js';

export type GuardCode = Exclude<
  IssueTransitionRefusalCode,
  | 'NO_OP'
  | 'STALE_TRANSITION'
  | 'WAITING_KIND_NOT_APPLICABLE'
  | 'NEEDS_NOT_APPLICABLE'
  | 'ISSUE_ARCHIVED'
  | 'OPEN_QUESTIONS'
  | 'CAUSE_NOT_APPLICABLE'
  | 'DEFECT_EVIDENCE_REQUIRED'
  | 'DEFECT_CAUSE_REQUIRED'
  | 'DEFECT_EVIDENCE_SHAPE'
  | 'DEFECT_EVIDENCE_NOT_FOUND'
>;

export interface GuardFault {
  code: GuardCode;
  detail: string;
  details: Record<string, unknown>;
}

export interface GuardContext {
  issue: { id: string; projectId: string };
  from: IssueStatus;
  to: IssueStatus;
  leftStatus?: IssueStatus | null | undefined;
  agency: ActorAgency;
  actorUserId: string;
  transitionReason?: string | undefined;
  waitingKind?: WaitingKind | undefined;
  executor: Pick<Tx, 'select' | 'execute'>;
  facts: IssueMoveFacts;
}

interface IssueMoveFacts {
  gates: IssueGates;
  admit: { permission: ProjectPermission; act: string };
  permissions: PermissionFacts;
  caller: CallerBox | null;
  holdOverride: HoldOverride | null;
  patternEntry: MoveEntryFacts | null;
  catalog: CatalogReading | null;
  failReturn: FailReturnFacts | null;
  filing?: OwedFiling | null;
  closeScope?: CloseScopeFacts | null;
  /** The host's merge a reopen cleared, which a close on the reopened round's passes writes back. */
  clearedLanding?: ObservedMerge | null;
}

const HOLD_OVERRIDES = ['releases.approve', 'project.admin'] as const;
type HoldOverride = (typeof HOLD_OVERRIDES)[number];

const ASKS_FOR_HOLDER: readonly IssueStatus[] = ['in_progress', 'awaiting_release', 'closed'];

async function holdOverrideOf(
  actorUserId: string,
  projectId: string,
): Promise<HoldOverride | null> {
  const actor = actorFor(actorUserId);
  for (const permission of HOLD_OVERRIDES) {
    if (await can(actor, permission, projectResource(projectId))) return permission;
  }
  return null;
}

export async function readIssueMoveFacts(args: {
  issue: { id: string; projectId: string };
  actorUserId: string;
  actorDeviceId?: string | null;
  from: IssueStatus;
  to: IssueStatus;
  unmet?: readonly UnmetInput[] | undefined;
  actor?: OutboxActor | undefined;
}): Promise<IssueMoveFacts> {
  const { issue } = args;
  const document = (await readProjectDocument(issue.projectId))?.document;
  const asksForHolder = ASKS_FOR_HOLDER.includes(args.to);
  const gates = Object.fromEntries(
    projectGates(document, null).map((g) => [g.id, g]),
  ) as IssueGates;
  const asksPages = args.to === 'awaiting_release' && gates.patterns.mode === 'enforce';
  return {
    caller: asksForHolder ? await callerBoxOf(args.actorUserId, args.actorDeviceId ?? null) : null,
    holdOverride: asksForHolder ? await holdOverrideOf(args.actorUserId, issue.projectId) : null,
    gates,
    admit: {
      permission: personGatePermission(effectiveApprovals(document), 'admit'),
      act: personGateAct(document, 'admit'),
    },
    permissions: await permissionFactsOf(args.actorUserId, issue.projectId),
    patternEntry: asksPages ? await readMoveEntryFacts(issue) : null,
    catalog: args.to === 'approved' ? await catalogOf(issue.projectId) : null,
    failReturn: asksFailReturn(args.from, args.to) ? await readFailReturn(db, issue) : null,
    filing: args.from === 'draft' && args.to === 'closed' ? await filingAnsweredBy(issue.id) : null,
    clearedLanding:
      args.from === 'reopen' && args.to === 'closed' && args.actor
        ? await readClearedLanding(issue, args.actor)
        : null,
    closeScope:
      args.to === 'closed'
        ? await readCloseScopeFacts(db, issue.projectId, args.unmet ?? [])
        : null,
  };
}

async function patternEntryGuard(
  tx: Pick<Tx, 'select' | 'execute'>,
  issueId: string,
  facts: MoveEntryFacts | null,
): Promise<Refusal | null> {
  if (!facts) return null;
  return moveEntryRefusal(tx, issueId, facts);
}

async function heldTakeGuard(ctx: GuardContext): Promise<GuardFault | null> {
  try {
    await refuseHeldTake(ctx.executor, ctx.issue.id, 'a move to `in_progress`', ctx.facts.gates);
    return null;
  } catch (err) {
    if (isRefusal(err, 'ISSUE_BLOCKED')) {
      return {
        code: 'ISSUE_BLOCKED',
        detail: err.refusals.map((r) => r.detail).join(' '),
        details: { from: ctx.from, to: ctx.to },
      };
    }
    throw err;
  }
}

async function holderGuard(ctx: GuardContext): Promise<GuardFault | null> {
  const holders = await runHoldersOf(ctx.executor, ctx.issue);
  if (holders.length > 0) return notTheHolder(ctx, holders);
  const holder = await issueHolder(ctx.executor, ctx.issue);
  if (holder) return null;
  const delivery = await readOpsDelivery(ctx.executor, ctx.issue.id);
  const route = isOpsDelivery(delivery)
    ? ` ${closeRouteFrom(ctx.issue.id, ctx.from, delivery)}`
    : '';
  return {
    code: 'NO_HOLDER',
    detail: `\`in_progress\` says a run is working this issue, and nothing holds it: no live lease on its work state, no live run session over it, and no job or run over it. To take it, ${claimDoor(ctx.issue.id)}, or declare a run session over it; an issue nobody holds stays at ${quote(ctx.from)} where a master can take it.${ctx.from === 'reopen' ? ' Held, and with every criterion passing, its next move is `awaiting_release`.' : ''}${route}`,
    details: { from: ctx.from, to: ctx.to },
  };
}

async function runHolderGuard(ctx: GuardContext): Promise<GuardFault | null> {
  return notTheHolder(ctx, await runHoldersOf(ctx.executor, ctx.issue));
}

function notTheHolder(ctx: GuardContext, holders: readonly RunHolder[]): GuardFault | null {
  if (ctx.facts.holdOverride) return null;
  const caller = ctx.facts.caller;
  if (callerHolds(holders, caller)) return null;
  const held =
    holders.length > 0
      ? `${holders.map(holderSentence).join(' and ')} holds it`
      : 'no run holds it';
  const asking = caller?.deviceId
    ? `the caller is device ${caller.deviceId}`
    : caller?.tokenId
      ? 'the caller is a token bound to no box that wrote no lease held here'
      : 'the caller is not a paired box or its token';
  const session = holders.find((h) => h.kind === 'run-session');
  const from =
    holders.length > 0
      ? 'Make the move from the holding run'
      : `Nobody holds it, so ${claimDoor(ctx.issue.id)}`;
  return {
    code: 'NOT_THE_HOLDER',
    detail: `${quote(ctx.to)} is the move of the run holding the issue, and ${held} while ${asking}. ${from}; or make it as someone holding ${HOLD_OVERRIDES.map(quote).join(' or ')} on the project.`,
    details: {
      from: ctx.from,
      to: ctx.to,
      holder: session
        ? { deviceId: session.deviceId, sessionId: session.sessionId, runId: session.runId }
        : null,
      holders: holders.map(holderShown),
      callerDeviceId: caller?.deviceId ?? null,
      permissions: HOLD_OVERRIDES,
    },
  };
}

async function planGuard(ctx: GuardContext): Promise<GuardFault | null> {
  const gate = ctx.facts.gates.plan_approval;
  const rows = (await ctx.executor.execute(sqlPlanRow(ctx.issue.id))) as unknown as Array<{
    plan: string | null;
    acceptance_criteria: string | null;
  }>;
  const row = rows[0];
  const missing = [
    isBlankPlan(row?.plan) ? 'plan' : null,
    isBlankPlan(row?.acceptance_criteria) ? 'acceptanceCriteria' : null,
  ].filter((m): m is string => m !== null);
  if (missing.length > 0) {
    return {
      code: 'PLAN_REQUIRED',
      detail: `\`approved\` is the plan checkpoint the next run builds from, and this issue has no ${missing.map(quote).join(' and ')} written. Write ${missing.length === 1 ? 'it' : 'them'} on the issue, then move it.`,
      details: { from: ctx.from, to: ctx.to, missing },
    };
  }
  if (gate.mode === 'enforce') {
    const denied = permissionRefusal(
      ctx.facts.permissions,
      'plans.approve',
      'moving an issue to `approved`',
    );
    if (denied) {
      return {
        code: denied.code,
        detail: `${denied.detail} Ask for it: park at \`needs_info\` with \`waitingKind: "needs_decision"\` naming the plan, and a holder of ${denied.permission} moves it once it is back. ${gateSays(gate)}`,
        details: {
          from: ctx.from,
          to: ctx.to,
          permission: denied.permission,
          scope: denied.scope,
          rule: gate.key,
          gate: gate.id,
          profile: gate.profile,
        },
      };
    }
  }
  return null;
}

async function designGuard(ctx: GuardContext): Promise<GuardFault | null> {
  const gate = ctx.facts.gates.design_record;
  if (gate.mode !== 'enforce') return null;
  const check = await designCheckOf(ctx.executor, ctx.issue, ctx.facts.catalog ?? undefined);
  if (check.passed) return null;
  return {
    code: check.code,
    detail: `${check.detail} ${gateSays(gate)}`,
    details: { from: ctx.from, to: ctx.to, missing: check.missing, gaps: check.gaps },
  };
}

function refusalOf(fault: GuardFault | null): Refusal | null {
  if (!fault) return null;
  return {
    code: fault.code,
    path: '/status',
    detail: fault.detail,
    details: fault.details,
  } as Refusal;
}

function entryGuardsOf(to: IssueStatus): readonly string[] {
  const entry = ISSUE_MACHINE.edges.find(
    (e) => e.to === to && !e.recovery && !PARK_STATUSES.includes(e.from),
  );
  return entry?.guards ?? [];
}

type IssueGuardContext = Omit<GuardContext, 'from' | 'to' | 'executor'> & {
  undo?: UndoAct | undefined;
  dropUndone?: { value: DropUndo | null } | undefined;
  recoveringRunId?: string | null | undefined;
  failReturned?: { note: string | null } | undefined;
  closeMoves?: { moves: MovedCriterion[] } | undefined;
  /** Set by the guard that closes a reopened issue on its passes, for the close to write back. */
  restoreLanding?: { merge: ObservedMerge | null } | undefined;
};

export function issueGuards(base: IssueGuardContext): Record<IssueGuard, Guard<'issue'>> {
  const ctxOf = (input: GuardInput<'issue'>): GuardContext => ({
    ...base,
    from: input.row.status,
    to: input.to,
    executor: input.tx,
  });
  const undoRefusal = async (ctx: GuardContext, want: UndoAct) => {
    const fault = await undoFault(ctx, base.undo, want, async () =>
      notTheHolder(ctx, await runHoldersOf(ctx.executor, ctx.issue)),
    );
    if (!fault && base.failReturned) base.failReturned.note = undoNote(want, ctx.to);
    return refusalOf(fault);
  };
  const guards: Record<IssueGuard, Guard<'issue'>> = {
    admit: async () => {
      const denied = permissionRefusal(
        base.facts.permissions,
        base.facts.admit.permission,
        base.facts.admit.act,
      );
      return denied ? ({ ...denied, path: '/status' } as Refusal) : null;
    },
    holder: async (input) => {
      const ctx = ctxOf(input);
      return refusalOf((await heldTakeGuard(ctx)) ?? (await holderGuard(ctx)));
    },
    plan_checkpoint: async (input) => refusalOf(await planGuard(ctxOf(input))),
    design: async (input) => refusalOf(await designGuard(ctxOf(input))),
    run_holder: async (input) => refusalOf(await runHolderGuard(ctxOf(input))),
    merged: async (input) => {
      // the cleared stamp is written before the status is, so the mark stands when the row closes
      if (base.restoreLanding?.merge) return null;
      const missing = await mergeNotRecorded(input.tx, { issueId: input.row.id, to: input.to });
      return missing
        ? ({
            code: missing.code,
            path: '/status',
            detail: missing.detail,
            details: missing.details,
          } as Refusal)
        : ((input.to === 'awaiting_release' &&
          (input.row.status === 'in_progress' || input.row.status === 'open')
            ? refusalOf(await awaitingReleaseNoCriteriaFault(ctxOf(input)))
            : null) ??
            (await patternsUnderGate(
              base.facts.gates.patterns,
              async () =>
                (await patternReleaseRefusal(input.tx, input.row.id)) ??
                (await patternEntryGuard(input.tx, input.row.id, base.facts.patternEntry)),
            )));
    },
    in_scope: async (input) => {
      const ctx = ctxOf(input);
      const holders = await runHoldersOf(ctx.executor, ctx.issue);
      // an ops delivery nobody holds was never claimed, so no run is there to close it from
      const ops =
        holders.length === 0 && isOpsDelivery(await readOpsDelivery(ctx.executor, ctx.issue.id));
      const held = ops ? null : notTheHolder(ctx, holders);
      return refusalOf(await inScopeGuard(ctx, held, base.closeMoves, input.tx));
    },
    ops_delivery: async (input) => {
      const ctx = ctxOf(input);
      return refusalOf(
        await opsDeliveryGuard(ctx, async () => {
          const holders = await runHoldersOf(ctx.executor, ctx.issue);
          return holders.length > 0 ? notTheHolder(ctx, holders) : null;
        }),
      );
    },
    design_delivered: async (input) => refusalOf(await designDeliveredGuard(ctxOf(input))),
    filing_released: async (input) =>
      refusalOf(await filingReleasedGuard(ctxOf(input), base.facts.filing ?? null)),
    not_releasing: (input) => releaseClaimRefusal(input.tx, input.row.id),
    undone: async (input) => undoRefusal(ctxOf(input), 'close'),
    drop_undone: async (input) => {
      const row = { id: input.row.id, status: input.row.status as IssueStatus };
      // held to the write, so no edge closes a loop between the check and the restore
      await lockXact(input.tx, 'issueDependencies', base.issue.projectId);
      const verdict = await dropUndoVerdict(input.tx, row, base.transitionReason, { to: input.to });
      if ('fault' in verdict) return refusalOf(verdict.fault);
      if (base.dropUndone) base.dropUndone.value = verdict;
      return null;
    },
    fail_routed: async (input) => {
      const ctx = ctxOf(input);
      // a wrongful reopen taken back to `closed` is the undo act's, whatever the design says
      if (base.undo === 'reopen' && input.to === 'closed') return undoRefusal(ctx, 'reopen');
      if (input.to === 'closed' && (await readDesignDelivery(ctx)).designOnly) {
        return refusalOf(await designDeliveredGuard(ctx));
      }
      const facts = base.facts.failReturn;
      const fault: GuardFault | null = facts
        ? failReturnFault(facts, { from: input.row.status, to: input.to, issueId: input.row.id })
        : {
            code: 'REOPEN_NOT_BY_REQUIREMENT_FAIL' as const,
            detail: `the move back from \`reopen\` was not read for this move to ${quote(input.to)}`,
            details: { from: input.row.status, to: input.to },
          };
      if (fault?.code === 'REOPEN_NOT_BY_REQUIREMENT_FAIL' && input.to === 'closed') {
        const passed = await reopenPassFault(ctx, async () => {
          const holders = await runHoldersOf(ctx.executor, ctx.issue);
          return holders.length > 0 ? notTheHolder(ctx, holders) : null;
        });
        if (passed === null) {
          if (base.restoreLanding) base.restoreLanding.merge = base.facts.clearedLanding ?? null;
          return null;
        }
        if (passed) return refusalOf(withPassRoute(fault, passed));
      }
      if (!fault && facts && base.failReturned) {
        base.failReturned.note = failReturnNote(facts, input.to);
      }
      return refusalOf(fault);
    },
    left_status: async (input) => {
      const left = base.leftStatus ?? null;
      if (left === input.to) return null;
      if (left !== null) {
        return refusalOf(edgeFault({ from: input.row.status, to: input.to, leftStatus: left }));
      }
      for (const name of entryGuardsOf(input.to)) {
        if (name === CHECKLIST_GUARD) {
          return refusalOf({
            code: 'ILLEGAL_TRANSITION',
            detail: `this park recorded no status it left, and ${quote(input.to)} is entered only through the edge that asks its checklist. Move it to a status the park can return to, or drop it.`,
            details: { from: input.row.status, to: input.to, leftStatus: null },
          });
        }
        const refused = await guards[name as IssueGuard](input);
        if (refused) return refused;
      }
      return null;
    },
    unheld: async (input) => {
      const holder = await issueHolder(
        input.tx,
        base.issue,
        new Date(),
        base.recoveringRunId ?? null,
      );
      if (!holder) return null;
      return refusalOf({
        code: 'ILLEGAL_TRANSITION',
        detail: `a recovery move hands back an \`in_progress\` issue nothing holds, and ${holder} holds this one — it stays with its holder`,
        details: { from: input.row.status, to: input.to, holder },
      });
    },
  };
  return guards;
}

async function patternsUnderGate(
  gate: ResolvedGate,
  check: () => Promise<Refusal | null>,
): Promise<Refusal | null> {
  if (gate.mode !== 'enforce') return null;
  const refused = await check();
  return refused ? gateRefusal(gate, refused) : null;
}

function sqlPlanRow(issueId: string) {
  return sql`SELECT plan, acceptance_criteria FROM issues WHERE id = ${issueId}`;
}

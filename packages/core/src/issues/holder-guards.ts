// The guards over who holds the issue a move is made on.

import { isRefusal } from '../lib/refusal.js';
import { refuseHeldTake } from './blocked-by.js';
import { closeRouteFrom, isOpsDelivery, readOpsDelivery } from './ops-delivery.js';
import {
  callerHolds,
  holderSentence,
  holderShown,
  type RunHolder,
  runHoldersOf,
} from './run-holder.js';
import { claimDoor, quote } from './transition-faults.js';
import type { GuardContext, GuardFault } from './transition-guards.js';
import { issueHolder } from './work-state.js';

export const HOLD_OVERRIDES = ['releases.approve', 'project.admin'] as const;

export async function heldTakeGuard(ctx: GuardContext): Promise<GuardFault | null> {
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

export async function holderGuard(ctx: GuardContext): Promise<GuardFault | null> {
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
    detail: `\`in_progress\` says a run is working this issue, and nothing holds it: no live lease on its work state, no live run session over it, and no job or run over it. To take it, ${claimDoor(ctx.issue.id)}, or declare a run session over it; an issue nobody holds stays at ${quote(ctx.from)} where a master can take it.${ctx.from === 'reopen' ? ' Held, with its landing marked, the release that carries it moves it to `awaiting_release`.' : ''}${route}`,
    details: { from: ctx.from, to: ctx.to },
  };
}

export function notTheHolder(ctx: GuardContext, holders: readonly RunHolder[]): GuardFault | null {
  const caller = ctx.facts.caller;
  if (callerHolds(holders, caller)) return null;
  const override = ctx.facts.holdOverride;
  if (override) {
    if (ctx.overrode && ctx.to === 'in_progress' && holders.length > 0) {
      ctx.overrode.note = overrideNote(ctx, holders, override);
    }
    return null;
  }
  const held =
    holders.length > 0
      ? `${holders.map(holderSentence).join(' and ')} holds it`
      : 'no run holds it';
  const asking = caller?.run
    ? `the caller is run ${caller.run.asked} on device ${caller.deviceId}`
    : caller?.deviceId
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

/** The record a move into in_progress under another caller's lease leaves: who overrode whose lease. */
function overrideNote(
  ctx: GuardContext,
  holders: readonly RunHolder[],
  permission: string,
): string {
  const caller = ctx.facts.caller;
  const who = caller?.run
    ? `run ${caller.run.asked} on device ${caller.deviceId}`
    : caller?.deviceId
      ? `device ${caller.deviceId}`
      : "this note's author";
  return `Moved to ${quote(ctx.to)} under another caller's lease: ${holders.map(holderSentence).join(' and ')} holds it. The move was made by ${who}, which does not hold it, through ${quote(permission)} on the project (the override \`NOT_THE_HOLDER\` names); the lease stays with its holder.`;
}

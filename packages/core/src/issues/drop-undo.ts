// The undo of a drop (ISS-2314, REQ-154): within DROP_UNDO_WINDOW_MS of the issue's latest drop, with
// a reason, the same issue leaves `dropped` for the status it was dropped from where that is one of
// DROP_RESTORABLE_STATUSES, else for `on_hold`, and the `blocks` edges its drop expired hold again.
// `dropUndoVerdict` is the one eligibility check: the undo door asks it for the target, every move
// out of `dropped` asks it before the write (`apply-transition.ts`), and the `drop_undone` guard asks
// it again under the row lock, so no entry point skips the window or the reason.

import {
  DROP_RESTORABLE_STATUSES,
  DROP_UNDO_WINDOW_MS,
  PARK_STATUSES,
} from '@forge/contracts/issue-machine';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Tx, TxOnly } from '../db/client.js';
import { type IssueStatus, issueDependencies, kernelTransitions } from '../db/schema.js';
import { lockXact } from '../lib/advisory-lock.js';
import { mergeNotRecorded } from './merged-at.js';
import { postIssueNotice } from './ports.js';
import { listRecordEvents } from './record-events/store.js';
import type { GuardFault } from './transition-guards.js';

const PARKABLE: readonly IssueStatus[] = [
  'open',
  'reopen',
  'in_progress',
  'approved',
  'awaiting_release',
];

/** What an eligible undo does: where it returns the issue, and the drop it takes back. */
export interface DropUndo {
  readonly target: IssueStatus;
  /** The status the latest drop left. */
  readonly earlier: IssueStatus;
  readonly droppedAt: Date;
  /** The status a return to `on_hold` records as the one it left, so its lift goes back there. */
  readonly leftOnPark: IssueStatus | null;
}

type Executor = Pick<Tx, 'select' | 'execute'>;

const q = (s: string) => `\`${s}\``;

const fault = (
  code: GuardFault['code'],
  detail: string,
  details: Record<string, unknown>,
): { fault: GuardFault } => ({ fault: { code, detail, details } });

async function latestDrop(executor: Executor, issueId: string) {
  const [row] = await executor
    .select({ from: kernelTransitions.fromStatus, at: kernelTransitions.createdAt })
    .from(kernelTransitions)
    .where(
      and(
        eq(kernelTransitions.entity, 'issue'),
        eq(kernelTransitions.entityId, issueId),
        eq(kernelTransitions.toStatus, 'dropped'),
      ),
    )
    .orderBy(desc(kernelTransitions.createdAt), desc(kernelTransitions.id))
    .limit(1);
  return row ?? null;
}

/** The status the park an issue was dropped from had left, read off its newest park record. */
async function parkLeftBefore(executor: Executor, issueId: string, at: Date) {
  const parks = await listRecordEvents(
    issueId,
    { kinds: ['park'], kernelOnly: true },
    executor as Tx,
  );
  const park = parks.filter((p) => p.createdAt.getTime() <= at.getTime()).at(-1);
  const left = park?.fields.find((f) => f.key === 'left-status')?.value ?? null;
  return PARKABLE.includes(left as IssueStatus) ? (left as IssueStatus) : null;
}

async function targetOf(
  executor: Executor,
  issueId: string,
  earlier: IssueStatus,
  droppedAt: Date,
): Promise<Pick<DropUndo, 'target' | 'leftOnPark'>> {
  if (PARK_STATUSES.includes(earlier)) {
    return { target: 'on_hold', leftOnPark: await parkLeftBefore(executor, issueId, droppedAt) };
  }
  // a run held an `in_progress` issue, and the drop ended it: its lift is taken by a holder again
  if (!DROP_RESTORABLE_STATUSES.includes(earlier)) return { target: 'on_hold', leftOnPark: null };
  if (earlier === 'awaiting_release') {
    const unmarked = await mergeNotRecorded(executor as never, { issueId, to: earlier });
    if (unmarked) return { target: 'on_hold', leftOnPark: null };
  }
  return { target: earlier, leftOnPark: null };
}

/**
 * Whether the drop of `issue` may be undone now with `reason`, and where to: the drop undo, or the
 * refusal naming why not. `to`, where the caller names one (the transition door), must be the
 * status the undo returns to.
 */
export async function dropUndoVerdict(
  executor: Executor,
  issue: { id: string; status: IssueStatus },
  reason: string | undefined,
  options: { to?: IssueStatus; now?: Date } = {},
): Promise<DropUndo | { fault: GuardFault }> {
  if (issue.status !== 'dropped') {
    return fault(
      'UNDO_NOT_APPLICABLE',
      `the undo of a drop takes a \`dropped\` issue back, and this one is at ${q(issue.status)}. Nothing is undone.`,
      { act: 'drop', from: issue.status, expected: 'dropped' },
    );
  }
  if (!reason?.trim()) {
    return fault(
      'TRANSITION_REASON_REQUIRED',
      'the undo of a drop carries why the drop was a mistake, as `reason`: a reason is required, and it is kept on the issue with who undid it and when. The issue stays `dropped`.',
      { act: 'drop', from: issue.status },
    );
  }
  const drop = await latestDrop(executor, issue.id);
  if (!drop?.from) {
    return fault(
      'UNDO_NOT_APPLICABLE',
      'this issue holds no recorded drop to measure the undo window from, so its drop cannot be undone. Nothing is undone.',
      { act: 'drop', from: issue.status },
    );
  }
  const now = options.now ?? new Date();
  const cutoff = new Date(drop.at.getTime() + DROP_UNDO_WINDOW_MS);
  if (now.getTime() >= cutoff.getTime()) {
    return fault(
      'UNDO_WINDOW_EXPIRED',
      `a drop is undone within 7 days of the issue's latest drop, and this one was dropped at ${drop.at.toISOString()}: the window closed at ${cutoff.toISOString()}. The issue stays \`dropped\`, its history and edges as they are.`,
      { act: 'drop', droppedAt: drop.at.toISOString(), cutoff: cutoff.toISOString() },
    );
  }
  const earlier = drop.from as IssueStatus;
  const { target, leftOnPark } = await targetOf(executor, issue.id, earlier, drop.at);
  if (options.to !== undefined && options.to !== target) {
    return fault(
      'ILLEGAL_TRANSITION',
      `the undo of this drop returns the issue to ${q(target)}${target === earlier ? ', the status it was dropped from' : ` for review: it was dropped from ${q(earlier)}, which an undo does not return to`}, not to ${q(options.to)}. Move it to ${q(target)}, or send \`POST /api/issues/${issue.id}/undo\` with { "act": "drop", "reason": <why> }.`,
      { from: issue.status, to: options.to, expected: target, earlier },
    );
  }
  return { target, earlier, droppedAt: drop.at, leftOnPark };
}

/**
 * The `blocks` edges the undone drop expired hold again: the issue's outgoing `blocks` edges whose
 * expiry is the drop's own moment (`drop-cascade.ts:expireBlocksEdgesOnDrop` stamps it in the
 * drop's transaction). An edge re-pointed or retracted since keeps what was done to it.
 */
export async function restoreBlocksEdgesOnUndo(
  tx: TxOnly,
  projectId: string,
  issueId: string,
): Promise<string[]> {
  await lockXact(tx, 'issueDependencies', projectId);
  // read in SQL: the drop's moment carries microseconds a JS Date drops
  const droppedAt = sql`(SELECT ${kernelTransitions.createdAt} FROM ${kernelTransitions}
    WHERE ${kernelTransitions.entity} = 'issue' AND ${kernelTransitions.entityId} = ${issueId}
      AND ${kernelTransitions.toStatus} = 'dropped'
    ORDER BY ${kernelTransitions.createdAt} DESC, ${kernelTransitions.id} DESC LIMIT 1)`;
  const restored = await tx
    .update(issueDependencies)
    .set({ validUntil: null })
    .where(
      and(
        eq(issueDependencies.fromIssueId, issueId),
        eq(issueDependencies.kind, 'blocks'),
        sql`${issueDependencies.validUntil} = ${droppedAt}`,
      ),
    )
    .returning({ toIssueId: issueDependencies.toIssueId });
  return restored.map((r) => r.toIssueId);
}

/** What the undo's move does beside its status: the drop's `blocks` edges back, and the notices. */
export async function afterDropUndo(
  tx: TxOnly,
  issue: { id: string; projectId: string },
  authorId: string,
  undo: DropUndo,
): Promise<void> {
  const dependents = await restoreBlocksEdgesOnUndo(tx, issue.projectId, issue.id);
  await postIssueNotice({ issueId: issue.id, authorId, body: dropUndoNote(undo) }, tx);
  for (const dependent of dependents) {
    await postIssueNotice(
      {
        issueId: dependent,
        authorId,
        body: 'Blocked again: the drop of the issue whose `blocks` edge expired on this one was undone, and the edge holds again.',
      },
      tx,
    );
  }
}

/** The notice the undo's move posts on the issue. */
export const dropUndoNote = (undo: DropUndo): string =>
  `The drop was undone: the issue is back at ${q(undo.target)}${undo.target === undo.earlier ? ', the status it was dropped from' : ` for review, dropped from ${q(undo.earlier)}`}, with its key, history and edges.`;

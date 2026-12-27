// The undo of a drop (ISS-2314): `dropUndoVerdict` is the one eligibility check, asked by the undo
// door, by every move out of `dropped` before the write, and by the `drop_undone` guard under lock.

import {
  DROP_RESTORABLE_STATUSES,
  DROP_UNDO_WINDOW_MS,
  PARK_STATUSES,
  PARKABLE_STATUSES,
} from '@forge/contracts/issue-machine';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Tx, TxOnly } from '../db/client.js';
import { type IssueStatus, issueDependencies, kernelTransitions } from '../db/schema.js';
import { lockXact } from '../lib/advisory-lock.js';
import { detectCycle } from './cycle-detect.js';
import { mergeNotRecorded } from './merged-at.js';
import { postIssueNotice } from './ports.js';
import { listRecordEvents } from './record-events/store.js';
import type { GuardFault } from './transition-guards.js';

export interface DropUndo {
  readonly target: IssueStatus;
  readonly earlier: IssueStatus;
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

async function parkLeftBefore(executor: Executor, issueId: string, at: Date) {
  const parks = await listRecordEvents(
    issueId,
    { kinds: ['park'], kernelOnly: true },
    executor as Tx,
  );
  const park = parks.filter((p) => p.createdAt.getTime() <= at.getTime()).at(-1);
  const left = park?.fields.find((f) => f.key === 'left-status')?.value ?? null;
  return PARKABLE_STATUSES.includes(left as IssueStatus) ? (left as IssueStatus) : null;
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
  if (!DROP_RESTORABLE_STATUSES.includes(earlier)) return { target: 'on_hold', leftOnPark: null };
  if (earlier === 'awaiting_release') {
    const unmarked = await mergeNotRecorded(executor as never, { issueId, to: earlier });
    if (unmarked) return { target: 'on_hold', leftOnPark: null };
  }
  return { target: earlier, leftOnPark: null };
}

type Asked = { id: string; status: IssueStatus };
type Options = { to?: IssueStatus; now?: Date };

export async function dropUndoVerdict(
  executor: Executor,
  issue: Asked,
  reason: string | undefined,
  options: Options = {},
): Promise<DropUndo | { fault: GuardFault }> {
  if (issue.status === 'dropped' && !reason?.trim()) {
    return fault(
      'TRANSITION_REASON_REQUIRED',
      'the undo of a drop carries why the drop was a mistake, as `reason`: a reason is required, and it is kept on the issue with who undid it and when. The issue stays `dropped`.',
      { act: 'drop', from: issue.status },
    );
  }
  return dropUndoStanding(executor, issue, options);
}

export async function dropUndoStanding(
  executor: Executor,
  issue: Asked,
  options: Options = {},
): Promise<DropUndo | { fault: GuardFault }> {
  if (issue.status !== 'dropped') {
    return fault(
      'UNDO_NOT_APPLICABLE',
      `the undo of a drop takes a \`dropped\` issue back, and this one is at ${q(issue.status)}. Nothing is undone.`,
      { act: 'drop', from: issue.status, expected: 'dropped' },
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
  const looped = await loopedByRestore(executor, issue.id);
  if (looped.length > 0) {
    return fault(
      'UNDO_EDGE_CYCLE',
      `the undo restores the \`blocks\` edges the drop expired, and the one onto ${looped.map(q).join(', ')} would now close a loop with edges added since the drop. Retract those edges first (\`POST /api/issues/<dependent>/dependencies\` with \`validUntil\` in the past), then undo. The issue stays \`dropped\`.`,
      { act: 'drop', dependsOnThis: looped },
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
  return { target, earlier, leftOnPark };
}

// in SQL: the drop's cascade stamps each edge with the drop's own moment, microseconds a Date drops
const expiredByDrop = (issueId: string) =>
  and(
    eq(issueDependencies.fromIssueId, issueId),
    eq(issueDependencies.kind, 'blocks'),
    sql`${issueDependencies.validUntil} = (SELECT ${kernelTransitions.createdAt} FROM ${kernelTransitions}
      WHERE ${kernelTransitions.entity} = 'issue' AND ${kernelTransitions.entityId} = ${issueId}
        AND ${kernelTransitions.toStatus} = 'dropped'
      ORDER BY ${kernelTransitions.createdAt} DESC, ${kernelTransitions.id} DESC LIMIT 1)`,
  );

async function loopedByRestore(executor: Executor, issueId: string): Promise<string[]> {
  const edges = await executor
    .select({ to: issueDependencies.toIssueId })
    .from(issueDependencies)
    .where(expiredByDrop(issueId));
  const looped: string[] = [];
  for (const { to } of edges) {
    if ((await detectCycle(to, issueId, executor as Tx)) !== null) looped.push(to);
  }
  return looped;
}

async function restoreBlocksEdgesOnUndo(
  tx: TxOnly,
  projectId: string,
  issueId: string,
): Promise<string[]> {
  await lockXact(tx, 'issueDependencies', projectId);
  const restored = await tx
    .update(issueDependencies)
    .set({ validUntil: null })
    .where(expiredByDrop(issueId))
    .returning({ toIssueId: issueDependencies.toIssueId });
  return restored.map((r) => r.toIssueId);
}

export async function afterDropUndo(
  tx: TxOnly,
  issue: { id: string; projectId: string },
  authorId: string,
  undo: DropUndo,
  reason: string | undefined,
): Promise<void> {
  const dependents = await restoreBlocksEdgesOnUndo(tx, issue.projectId, issue.id);
  await postIssueNotice({ issueId: issue.id, authorId, body: dropUndoNote(undo, reason) }, tx);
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

const dropUndoNote = (undo: DropUndo, reason: string | undefined): string =>
  `The drop was undone: the issue is back at ${q(undo.target)}${undo.target === undo.earlier ? ', the status it was dropped from' : ` for review, dropped from ${q(undo.earlier)}`}, with its key, history and edges.${reason?.trim() ? `\n\nReason: ${reason.trim()}` : ''}`;

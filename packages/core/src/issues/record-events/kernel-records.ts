import { PARK_STATUSES } from '@forge/contracts/issue-machine';
import type { Tx } from '../../db/client.js';
import type { IssueStatus, WaitingKind } from '../../db/schema.js';
import type { WorkStep } from '../../db/schema-issue-work-state.js';
import type { Actor } from '../activity.js';
import { actorAgency } from '../actor-agency.js';
import type { TransitionWriteInput } from '../apply-transition.js';
import { type RecordEventField, writeKernelRecord } from './store.js';

interface MoveRecord {
  readonly issueId: string;
  readonly actor: Actor;
  readonly from: IssueStatus;
  readonly to: IssueStatus;
  readonly reopenCount: number;
  readonly step: WorkStep | null;
  readonly reason: string | null;
  readonly recovery: boolean;
  readonly leftStatus: IssueStatus | null;
  readonly waitingKind: WaitingKind | null;
  readonly needs: string | null;
}

export function moveOf(
  input: TransitionWriteInput,
  reopenCount: number,
  dropUndone: { leftOnPark: IssueStatus | null } | null = null,
): MoveRecord {
  const { actor, options, fromStatus, toStatus } = input;
  return {
    issueId: input.issue.id,
    actor: { type: actor.type, id: actor.id, agency: actorAgency(actor) },
    from: fromStatus,
    to: toStatus,
    reopenCount,
    step: input.step,
    reason: options.transitionReason?.trim() || options.reason || null,
    recovery: input.recovering,
    leftStatus: dropUndone
      ? dropUndone.leftOnPark
      : PARK_STATUSES.includes(fromStatus)
        ? input.leftStatus
        : fromStatus,
    waitingKind: toStatus === 'needs_info' ? (options.waitingKind ?? null) : null,
    needs: options.needs?.trim() || null,
  };
}

const field = (key: string, value: string | null | undefined): RecordEventField[] =>
  value === null || value === undefined || value === '' ? [] : [{ key, value }];

function parkRecordFields(move: MoveRecord): RecordEventField[] {
  return [
    { key: 'status', value: move.to },
    ...field('kind', move.to === 'needs_info' ? move.waitingKind : null),
    ...field('why', move.reason),
    ...field('left-status', move.leftStatus),
    ...field('needs', move.needs),
  ];
}

/**
 * What a move adds to its `kernel_transitions` row and outbox event, on the move's own transaction,
 * and only where that row has no column for it: a park's why, kind and needs (`record.park`, read
 * by the park view). Any other move writes no record here.
 */
export async function recordMove(tx: Tx, move: MoveRecord): Promise<void> {
  if (!PARK_STATUSES.includes(move.to)) return;
  await writeKernelRecord(tx, {
    issueId: move.issueId,
    actor: move.actor,
    kind: 'park',
    fields: parkRecordFields(move),
  });
}

/**
 * The park record of a park re-pointed or re-kinded where it stands (`park-repoint.ts`): no status
 * moves and no `kernel_transitions` row is written, so this record is what says the park waits on
 * something new, and when (`park-since.ts`). `rekind-from` names the kind it was, on a re-kind.
 */
export async function recordRepoint(
  tx: Tx,
  repoint: {
    issueId: string;
    actor: Actor;
    waitingKind: WaitingKind | null;
    rekindFrom: WaitingKind | null;
    reason: string;
    leftStatus: IssueStatus | null;
    needs: string | null;
  },
): Promise<void> {
  await writeKernelRecord(tx, {
    issueId: repoint.issueId,
    actor: repoint.actor,
    kind: 'park',
    fields: [
      { key: 'status', value: 'needs_info' },
      ...field('kind', repoint.waitingKind),
      ...field('why', repoint.reason),
      ...field('left-status', repoint.leftStatus),
      ...field('needs', repoint.needs),
      ...field('rekind-from', repoint.rekindFrom),
    ],
  });
}

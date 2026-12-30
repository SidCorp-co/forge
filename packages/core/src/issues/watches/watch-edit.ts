// Withdrawing and editing a watch (ISS-1638): a wrongly written watch reopened ISS-1536 by itself on
// 2026-12-06 and stayed tripped, and nothing could take it back. The run holding the issue withdraws
// a watch, which removes it so the settle sweep never reads it again while the issue's history keeps
// what it was and what it settled to, or edits an open one. Anyone else, an unknown watch and an edit
// of a settled watch are refused by name. A withdrawal never moves the issue's status.

import type { WatchRefusalCode } from '@forge/contracts/issues';
import { and, eq } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import { issueWatches, type WatchScope } from '../../db/schema-issue-watches.js';
import { refuser } from '../../lib/refusal.js';
import { type Actor, recordActivityTx } from '../activity.js';
import type { CallerBox } from '../caller-box.js';
import { callerHolds, holderSentence, runHoldersOf } from '../run-holder.js';
import { assertCompiles, assertDeadlineAhead } from './watch-store.js';

const refuseWatch = refuser<WatchRefusalCode>('WATCH_REFUSED');

export const WATCH_WITHDRAWN = 'issue.watch.withdrawn';
export const WATCH_EDITED = 'issue.watch.edited';

/** Who withdraws or edits: the actor on the history row, and the box read against the holder. */
export interface WatchWriter {
  actor: Actor;
  box: CallerBox;
}

/** The fields an edit may change on an open watch. */
export interface WatchEdit {
  expectedPattern?: string | undefined;
  badPattern?: string | undefined;
  deadline?: Date | undefined;
  scope?: WatchScope | undefined;
}

type WatchRow = typeof issueWatches.$inferSelect;

async function lockedWatch(tx: Tx, issueId: string, watchId: string): Promise<WatchRow> {
  const [row] = await tx
    .select()
    .from(issueWatches)
    .where(and(eq(issueWatches.id, watchId), eq(issueWatches.issueId, issueId)))
    .for('update');
  if (!row) {
    throw refuseWatch(
      'WATCH_UNKNOWN',
      `no watch ${watchId} stands on issue ${issueId}; \`GET /api/issues/${issueId}/watches\` lists the ones that do.`,
      'watchId',
    );
  }
  return row;
}

async function assertHolder(tx: Tx, issueId: string, box: CallerBox, act: string): Promise<void> {
  const holders = await runHoldersOf(tx, { id: issueId });
  if (callerHolds(holders, box)) return;
  const held =
    holders.length > 0
      ? `${holders.map(holderSentence).join(' and ')} holds it`
      : 'no run holds it';
  throw refuseWatch(
    'WATCH_NOT_HOLDER',
    `${act} a watch is the move of the run holding the issue: ${held}, and this caller is not that run's box or the token that wrote its lease. Do it from the holding run, or claim the issue first by writing its lease (PATCH /api/issues/${issueId} with \`sessionContext.lease\`).`,
  );
}

/** The watch as the history row keeps it. */
const kept = (w: WatchRow) => ({
  id: w.id,
  criterion: w.criterion,
  source: w.source,
  scope: w.scope,
  expectedPattern: w.expectedPattern,
  badPattern: w.badPattern,
  deadline: w.deadline.toISOString(),
  status: w.status,
  evidence: w.evidence,
  settledAt: w.settledAt?.toISOString() ?? null,
});

/** Withdraw a watch as the issue's holder: it is removed, and the issue's history keeps it. */
export async function withdrawWatch(issueId: string, watchId: string, writer: WatchWriter) {
  return db.transaction(async (tx) => {
    const row = await lockedWatch(tx, issueId, watchId);
    await assertHolder(tx, issueId, writer.box, 'Withdrawing');
    await tx.delete(issueWatches).where(eq(issueWatches.id, row.id));
    await recordActivityTx(tx, {
      issueId,
      actor: writer.actor,
      action: WATCH_WITHDRAWN,
      payload: { watch: kept(row) },
    });
    return { withdrawn: kept(row) };
  });
}

/** Edit an open watch as the issue's holder; a settled one keeps its outcome and is refused. */
export async function editWatch(
  issueId: string,
  watchId: string,
  edit: WatchEdit,
  writer: WatchWriter,
  now: Date = new Date(),
) {
  const changes = Object.fromEntries(
    Object.entries(edit).filter(([, v]) => v !== undefined),
  ) as WatchEdit;
  if (Object.keys(changes).length === 0) {
    throw refuseWatch(
      'WATCH_EDIT_EMPTY',
      'the edit names no field to change: send one or more of `expectedPattern`, `badPattern`, `deadline`, `scope`.',
    );
  }
  if (changes.deadline) assertDeadlineAhead(changes.deadline, now);
  if (changes.expectedPattern) await assertCompiles('expectedPattern', changes.expectedPattern);
  if (changes.badPattern) await assertCompiles('badPattern', changes.badPattern);
  return db.transaction(async (tx) => {
    const row = await lockedWatch(tx, issueId, watchId);
    await assertHolder(tx, issueId, writer.box, 'Editing');
    if (row.status !== 'open') {
      throw refuseWatch(
        'WATCH_SETTLED',
        `watch ${row.id} is \`${row.status}\` since ${row.settledAt?.toISOString()}, and a settled watch keeps the outcome it wrote. To watch again, withdraw it (DELETE /api/issues/${issueId}/watches/${row.id}) and store a new one.`,
      );
    }
    if (changes.scope && row.source === 'workflow_runs') {
      throw refuseWatch(
        'WATCH_SCOPE_INVALID',
        `a \`workflow_runs\` watch takes no scope edit: its workflow is checked against its store when it is stored, so withdraw it (DELETE /api/issues/${issueId}/watches/${row.id}) and store a new one.`,
        'scope',
      );
    }
    const [next] = await tx
      .update(issueWatches)
      .set(changes)
      .where(and(eq(issueWatches.id, row.id), eq(issueWatches.status, 'open')))
      .returning();
    await recordActivityTx(tx, {
      issueId,
      actor: writer.actor,
      action: WATCH_EDITED,
      before: kept(row),
      after: next ? kept(next) : null,
    });
    return next;
  });
}

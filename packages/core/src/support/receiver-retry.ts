// A receiver turn that timed out while its session was reaped (ISS-2161, ISS-2190) is tried again while
// tries are left, then handed on failed: `again` goes back to pending for the next placed session, `spent`
// is the rest. A row retried and then placed leaves state `failed`, so the room's RECEIVER_UNPLACED health
// line (`health.ts:unplacedByReceiverOf`) counts only rows still failed.

import type { ActionRow } from './store.js';

export function splitOverdue<R extends Pick<ActionRow, 'output'>>(
  rows: readonly R[],
  tries: number,
): { again: R[]; spent: R[] } {
  const again: R[] = [];
  const spent: R[] = [];
  for (const r of rows) {
    const attempt =
      (r.output as { receiver?: { attempt?: number } } | null)?.receiver?.attempt ?? 0;
    (attempt < tries ? again : spent).push(r);
  }
  return { again, spent };
}

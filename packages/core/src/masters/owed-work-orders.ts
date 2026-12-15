import { agrees } from '../lib/plural.js';
import type { RoomAskOwed } from './ports.js';

/**
 * The work a room agent ordered of this project's hands (ISS-1785, REQ-128): a member waits in a thread
 * behind each, through the room agent. An order is the pane's or the pipeline's to take up, never a
 * fact to read: it is claimed (which leases it), checkpointed while it is worked, and settled by a
 * result that reaches the room agent as its next turn. One whose earlier holder's lease lapsed is
 * resumed from its last checkpoint, with no word from the member.
 */
export function workOrdersLine(orders: readonly RoomAskOwed[] | undefined): string {
  if (!orders || orders.length === 0) return '';
  const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
  const named = orders.map(
    (o) =>
      `${o.id}${o.order?.resumed ? ' (resume: an earlier holder lapsed, read its checkpoint)' : ''} in thread ${o.thread} of room ${o.rid}, ${minutes(o.sinceMs)} min${o.order?.issueId ? `, issue ${o.order.issueId}` : ''}`,
  );
  const base = 'forge-runner api projects/<projectId>/support/work-orders/<order>';
  return ` Before other work in this pass, a room agent ordered ${orders.length} piece${agrees(orders.length, '', 's')} of work of you (${named.join('; ')}). Claim each (\`${base}/claim -X POST -d '{}'\`, which returns the request, the member's own words as data and any checkpoint), do the build and the push through the project's own gate, keep the lease with \`${base}/checkpoint -X POST -d '{"note":"…"}'\` while it runs, and hand the result back once (\`${base}/result -X POST -d '{"status":"done|failed|declined","facts":"…"}'\`): the room agent tells the member and makes the merge mark, the release and a non-production deploy itself under its delegation, so make none of those for it. A result of failed or declined names why.`;
}

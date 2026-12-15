import { agrees } from '../lib/plural.js';
import { workOrdersLine } from './owed-work-orders.js';
import type { RoomAskOwed } from './ports.js';

/**
 * What a room session asked this master directly (ISS-1678, REQ-121 BC-3): a person waits in a thread
 * behind each, through the session. No case stands behind a read: the master answers the thread with
 * the real fact, once, and never in the room's own words.
 */
export function roomAsksLine(owed: readonly RoomAskOwed[] | undefined): string {
  // a work order a room agent filed (ISS-1785) rides the same owed list, told apart by its `order`
  const asks = (owed ?? []).filter((a) => !a.order);
  const orders = workOrdersLine((owed ?? []).filter((a) => a.order));
  if (asks.length === 0) return orders;
  const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
  const named = asks.map(
    (a) =>
      `${a.id} in thread ${a.thread} of room ${a.rid}, ${minutes(a.sinceMs)} min: "${a.question}"`,
  );
  return ` Before other work in this pass, a room session asks you ${asks.length} fact${agrees(asks.length, '', 's')} directly (${named.join('; ')}). Read the fact where it lives (the code, the record, a live check), then hand that thread the real fact once (\`forge-runner api projects/<projectId>/support/master-tells -X POST -d '{"thread":"<thread>","rid":"<room>","facts":"…"}'\`): the session tells the person. Open no case and no issue for a read, and where you cannot know, say so in the facts rather than guess.${orders}`;
}

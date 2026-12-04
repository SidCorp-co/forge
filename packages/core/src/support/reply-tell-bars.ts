// The bars a master's hand-over of facts to a room's bot can break (ISS-1585, ISS-1588), named per room:
// a turn that ended with nothing posted, one answered only by an edit of an earlier post, and an edit
// of a post past the taught window. Read and counted, never refused (`reply-metrics.ts:barBreaches`).

import { SUPPORT_EDIT_WINDOW_MINUTES } from './edit-tool.js';
import type { BarBreach, RoomReplyMetrics } from './reply-metrics.js';

/** The rules a hand-over can break. */
export type TellRule = 'tell_unposted' | 'tell_edited' | 'late_edit';

export function tellBreaches(m: RoomReplyMetrics): BarBreach[] {
  const out: BarBreach[] = [];
  if (m.unpostedTells > 0) {
    out.push({
      room: m.room,
      rule: 'tell_unposted',
      detail: `${m.unpostedTells} tell(s) of facts to the bot ended its turn with nothing posted, the bar is none: read each at master-tells/:tellId, and give the bot the facts again`,
    });
  }
  if (m.editedTells > 0) {
    out.push({
      room: m.room,
      rule: 'tell_edited',
      detail: `${m.editedTells} tell(s) of facts to the bot were answered only by an edit of an earlier post, which notifies nobody, the bar is none: read each at master-tells/:tellId, and give the bot the facts again as a new post`,
    });
  }
  if (m.lateEdits > 0) {
    out.push({
      room: m.room,
      rule: 'late_edit',
      detail: `${m.lateEdits} edit(s) after a tell of facts to the bot changed a post older than ${SUPPORT_EDIT_WINDOW_MINUTES} minutes, the bar is none: an edit corrects only its own latest post within that window`,
    });
  }
  return out;
}

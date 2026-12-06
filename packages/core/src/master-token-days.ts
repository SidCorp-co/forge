// The owner's one token line a day (ISS-1639): each finished day the master's passes cost is told to
// the project's owner once. It sits apart from the health sweep so that sweep coordinates no more
// modules than its own three parts need.

import { markTokenDayTold, tokenDayLine, untoldTokenDays } from './masters/token-meter.js';
import { emitNotification } from './notifications/index.js';
import { projectCreatorOf } from './projects/index.js';

/** Tell the owner each finished day's line once: the notice carries a key, so a repeat is held back. */
export async function tellTokenDays(now: Date = new Date()): Promise<number> {
  let told = 0;
  for (const day of await untoldTokenDays(now)) {
    const owner = await projectCreatorOf(day.projectId);
    if (owner) {
      const line = tokenDayLine(day);
      await emitNotification({
        userId: owner,
        projectId: day.projectId,
        type: 'ops_alert',
        severity: day.wasted > 0 ? 'warning' : 'info',
        title: line.title,
        body: line.body,
        dedupeKey: `master-tokens:${day.projectId}:${day.day}`,
      });
      told += 1;
    }
    await markTokenDayTold(day.projectId, day.day);
  }
  return told;
}

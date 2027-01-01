import { guideCall } from '../guides/index.js';
import { agrees } from '../lib/plural.js';
import type { SlotShortfallOwed } from './ports.js';

/** A free slot beside a waiting queue is asked once per stretch: its key is when the count last moved (REQ-148 BC-2). */
export const slotShortfallWork = (s: SlotShortfallOwed): string => `run-slots:short|${s.since}`;

export function slotShortfallLine(short: readonly SlotShortfallOwed[] | undefined): string {
  const [s] = short ?? [];
  if (!s) return '';
  const held = s.counts === 'builders' ? 'builder runs of its max' : 'run slots';
  return ` ${s.live} of ${s.max} ${held} are in use while ${s.queued} admissible row${agrees(s.queued, ' waits', 's wait')}, and a slot has stood free for ${s.minutes} minutes: declare the next queued row now, up to the max, or record on it what holds it (\`forge-runner api issues/<id>/events -X POST\`), as \`${guideCall('forge-master')}\` says of a freed slot.`;
}

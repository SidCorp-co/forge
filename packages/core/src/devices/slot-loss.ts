// What other projects' work on a box costs one project's slots, said by name (ISS-2284 c31): on
// 12-25 a project's slots fell from 7 to 5 while sid-growth gates, agenfold tsc and an ffmpeg job
// ran on the same box, and its standing said nothing.

import type { MasterSlotsLost } from '@forge/contracts/master-standing';
import type { BoxSlots } from './box-slots.js';

const held = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** One other project's live work on the box, as its slots row counts it. */
function sourceOf(p: BoxSlots['projects'][number]): string {
  const name = p.name ?? p.projectId;
  if (p.runs === undefined || p.jobs === undefined) return `${name} ${held(p.inUse, 'slot')}`;
  const parts = [
    ...(p.jobs > 0 ? [held(p.jobs, 'gate or steward job')] : []),
    ...(p.runs > 0 ? [held(p.runs, 'run')] : []),
  ];
  return `${name} ${parts.join(', ')}`;
}

/**
 * The slots the project could hold were the box its own, less what it may take now beside the other
 * projects' work, and whose work takes them; null where nothing is lost. Where the box has no room
 * to lend, the measure that says so is named too, since load Forge did not start (an ffmpeg job)
 * shows only there.
 */
export function slotsLostToOthers(box: BoxSlots, projectId: string): MasterSlotsLost | null {
  const capacity = box.capacity ?? 0;
  const mine = box.projects.find((p) => p.projectId === projectId);
  const reach = mine ? mine.ceiling.share + mine.ceiling.lent : capacity;
  const lost = Math.max(0, capacity - reach);
  const others = box.projects.filter((p) => p.projectId !== projectId && p.inUse > 0);
  if (lost === 0 || others.length === 0) return null;
  const sources = others.map(sourceOf);
  const room = box.room.has ? '' : `; no slot is lent past the shares because ${box.room.why}`;
  return {
    slots: lost,
    sources: others.map((p) => ({
      projectId: p.projectId,
      name: p.name ?? null,
      inUse: p.inUse,
    })),
    said: `${held(lost, 'slot')} of this box's ${capacity} go to other projects' work on it: ${sources.join('; ')}${room}`,
  };
}

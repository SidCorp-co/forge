// ISS-2284 c31: other projects' work on a box cuts a project's slots only by name.
import { describe, expect, it } from 'vitest';
import type { BoxSlots, ProjectSlots } from './box-slots.js';
import { ceilingOf, type ProjectNow } from './run-slots.js';
import { slotsLostToOthers } from './slot-loss.js';

const now = (
  projectId: string,
  inUse: number,
  wants: number,
): ProjectNow & { waiting: number } => ({
  projectId,
  inUse,
  wants,
  urgent: false,
  owed: false,
  waiting: Math.max(0, wants - inUse),
});

function box(
  projects: Array<ProjectNow & { waiting: number; name?: string; runs?: number; jobs?: number }>,
  capacity: number,
  room: BoxSlots['room'] = { has: true, why: 'room' },
): BoxSlots {
  const rows: ProjectSlots[] = projects.map(({ owed: _o, ...p }) => ({
    ...p,
    slots: 0,
    lent: 0,
    ceiling: ceilingOf(projects, capacity, p.projectId),
  }));
  return { capacity, projects: rows, room };
}

describe('slotsLostToOthers', () => {
  it('names each other project whose work takes slots, and how many this one lost (12-25: 7 to 5)', () => {
    const b = box(
      [
        { ...now('forge', 3, 9), name: 'forge', runs: 3, jobs: 0 },
        { ...now('g', 1, 1), name: 'sid-growth', runs: 0, jobs: 1 },
        { ...now('a', 1, 1), name: 'agenfold', runs: 0, jobs: 1 },
      ],
      7,
      { has: false, why: 'CPU pressure is 91% (PSI some avg10), over the 80% ceiling' },
    );
    const lost = slotsLostToOthers(b, 'forge');
    expect(lost?.slots).toBe(2);
    expect(lost?.said).toContain("2 slots of this box's 7 go to other projects' work");
    expect(lost?.said).toContain('sid-growth 1 gate or steward job');
    expect(lost?.said).toContain('agenfold 1 gate or steward job');
    expect(lost?.said).toContain('CPU pressure is 91%');
    expect(lost?.sources.map((s) => s.name)).toEqual(['sid-growth', 'agenfold']);
  });

  it('says nothing where the project is alone on the box, or loses nothing to the others', () => {
    expect(
      slotsLostToOthers(box([{ ...now('forge', 2, 9), name: 'forge' }], 7), 'forge'),
    ).toBeNull();
    const idle = box([{ ...now('forge', 2, 9) }, { ...now('g', 0, 0), name: 'sid-growth' }], 7);
    expect(slotsLostToOthers(idle, 'forge')).toBeNull();
  });

  it('names a project by id and its slots whole on a row worked out before the names were kept', () => {
    const b = box([now('forge', 1, 9), now('0f5e', 2, 2)], 4);
    expect(slotsLostToOthers(b, 'forge')?.said).toContain('0f5e 2 slots');
  });
});

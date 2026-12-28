// @direct-test-of packages/core/src/masters/owed-owner-waits.ts
// ISS-1603 c6: a wait on the owner sat a day with only the master re-asking by habit; now its pass raises it once, then holds it.
import { describe, expect, it } from 'vitest';
import { masterWork, type Owed, owedLine } from './owed.js';
import type { OwnerWaitOwed } from './ports.js';
import { workLines } from './work-lines.js';

const FREE = { held: 1, inUse: 0 };
const lists =
  'designs designApprovals revisions breakdowns triages confirms comments documents builderRuns releaseNotes warnedNotes unnamedReleases releaseMerges releaseApprovals releaseActs standingActs answers stewardAsks questions landedWork wedgedWork marks filings recordings releaseHolds endedRunHolds requests carriers intakeFailures reviews liveChecks'.split(
    ' ',
  );
const none = {
  ...Object.fromEntries(lists.map((l) => [l, []])),
  contentLanguage: 'en',
} as unknown as Owed;
const proxy: OwnerWaitOwed = {
  wait: 'release:v0.5.0:release.approve',
  ask: 'Approve release 0.5.0',
  link: 'https://forge.test/p/proxy/releases/0.5.0',
  since: '2026-12-25T14:09:00.000Z',
  owes: ['chuong'],
  surfaced: { row: 'row-1', rid: 'ops', thread: 'tech-1', at: '2026-12-25T14:39:00.000Z' },
  raisedAt: null,
};
const raised = { ...proxy, raisedAt: '2026-12-26T14:40:00.000Z' };

describe('a wait on the owner past a day, on the master’s pass', () => {
  it('is work to raise once in his thread, naming the surfaced row', () => {
    const owed = { ...none, ownerWaitsToRaise: [proxy] };
    const line = owedLine(owed);
    expect(line).toContain(
      '"Approve release 0.5.0" (https://forge.test/p/proxy/releases/0.5.0), on chuong',
    );
    expect(line).toContain('thread tech-1 of room ops');
    expect(line).toContain('"answers":["<row>"]');
    expect(line).toContain('row row-1');
    expect(masterWork([], owed, 'direct', FREE).owed).toBe(1);
  });

  it('sends the master to a case’s log first and names the call that records it overtaken', () => {
    const line = owedLine({ ...none, ownerWaitsToRaise: [{ ...proxy, wait: 'case:4ee55f5b' }] });
    expect(line).toContain('case 4ee55f5b, https://');
    expect(line).toContain('read its log first (`forge-runner api cases/<caseId>`)');
    expect(line).toContain('"overtaken":{"evidence":');
    expect(line.indexOf('read its log first')).toBeLessThan(line.indexOf('Raise each'));
    expect(owedLine({ ...none, ownerWaitsToRaise: [proxy] })).not.toContain('overtaken');
  });

  it('once raised it is held: said on every later nudge, never counted, never asked again', () => {
    const owed = { ...none, ownerWaitsHeld: [raised] };
    expect(masterWork([], owed, 'direct', FREE).owed).toBe(0);
    const before = workLines([], owed, false);
    const ask = { id: 'a1', rid: 'r1', thread: 't1', question: 'a new message?', sinceMs: 60_000 };
    const later = masterWork([], { ...owed, roomAsks: [ask] }, 'direct', FREE, before);
    expect(later.nudge).toContain('Held on the owner, already asked in his thread: 1');
    expect(later.nudge).toContain('do not ask again');
    expect(later.nudge).not.toContain('Raise each once');
  });

  it('names at most three held waits, oldest first, and counts the rest', () => {
    const many = [0, 1, 2, 3, 4].map((n) => ({
      ...raised,
      wait: `w${n}`,
      ask: `ask ${n}`,
      since: `2026-12-2${n}T00:00:00.000Z`,
    }));
    const line = owedLine({ ...none, ownerWaitsHeld: many.reverse() });
    expect(line).toContain(': 5 ("ask 0"');
    expect(line).toContain('"ask 2"');
    expect(line).not.toContain('"ask 3"');
    expect(line).toContain('and 2 more');
  });
});

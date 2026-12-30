// @direct-test-of packages/core/src/masters/owed-room-incidents.ts
// @direct-test-of packages/core/src/masters/owed.ts
// @direct-test-of packages/core/src/masters/work-lines.ts
// REQ-138 BC-2 (ISS-2046, ISS-2138): a thread an explicit stop holds is said to its master on every nudge, never counted as work.
import { describe, expect, it } from 'vitest';
import { masterWork, type Owed, owedLine } from './owed.js';
import type { RoomIncidentOwed } from './owed-room-incidents.js';
import { workLines } from './work-lines.js';

const FREE = { held: 1, inUse: 0 };
const careful: RoomIncidentOwed = {
  id: 'i1',
  rid: 'r1',
  thread: 't1',
  signal: 'complaint',
  quote: 'an invented complaint',
  at: '2026-01-05T09:47:00.000Z',
  wordDoor: '/api/projects/p1/support/room-incidents/i1/word',
  word: null,
  stopped: false,
};
const paused: RoomIncidentOwed = { ...careful, stopped: true };
const ask = { id: 'a1', rid: 'r1', thread: 't1', question: 'an open question?', sinceMs: 60_000 };
const lists =
  'designs designApprovals revisions breakdowns triages confirms comments documents builderRuns releaseNotes warnedNotes unnamedReleases releaseMerges releaseApprovals releaseActs standingActs answers stewardAsks questions landedWork wedgedWork marks filings recordings releaseHolds endedRunHolds requests carriers intakeFailures reviews liveChecks'.split(
    ' ',
  );
const none = {
  ...Object.fromEntries(lists.map((l) => [l, []])),
  contentLanguage: 'en',
} as unknown as Owed;

describe('a room incident on the master’s pass line', () => {
  it('a complaint alone tells the master to take care in its thread and never to stop', () => {
    const line = owedLine({ ...none, roomIncidents: [careful], roomAsks: [ask] });
    expect(line).toContain('CARE IN THREAD t1 OF ROOM r1');
    expect(line).toContain('You are not paused');
    expect(line).not.toContain('STOP POSTING');
    expect(line).toContain('projects/p1/support/room-incidents/i1/stop');
  });

  it('an explicit stop comes before the room’s waiting message and outranks it', () => {
    const line = owedLine({ ...none, roomIncidents: [paused], roomAsks: [ask] });
    expect(line).toContain('STOP POSTING IN THREAD t1 OF ROOM r1');
    expect(line).toContain('projects/p1/support/room-incidents/i1/word -X POST');
    expect(line.indexOf('STOP POSTING')).toBeLessThan(line.indexOf('an open question?'));
  });

  it('is no work of its own, and stands on each later nudge until the word', () => {
    const owed = { ...none, roomIncidents: [paused] };
    expect(masterWork([], owed, 'direct', FREE).owed).toBe(0);
    const before = workLines([], owed, false);
    const later = masterWork([], { ...owed, roomAsks: [ask] }, 'direct', FREE, before);
    expect(later.nudge).toContain('STOP POSTING IN THREAD t1 OF ROOM r1');
    const word = { ...paused, word: 'go on, short' };
    const resumed = masterWork([], { ...none, roomIncidents: [word] }, 'direct', FREE, before);
    expect(resumed.nudge).toContain('"go on, short"');
    expect(resumed.nudge).not.toContain('STOP POSTING');
  });
});

describe('ISS-2287 c27: the incident line says whether the master posted in the thread', () => {
  it('tells a master that never spoke there that it may say so and post nothing', () => {
    const never = owedLine({ ...none, roomIncidents: [{ ...careful, postedInThread: false }] });
    expect(never).toContain('You never posted in that thread');
    const spoke = owedLine({ ...none, roomIncidents: [{ ...careful, postedInThread: true }] });
    expect(spoke).toContain('You have posted in that thread.');
    expect(spoke).not.toContain('You never posted');
  });
});

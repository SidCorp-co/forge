import { describe, expect, it } from 'vitest';
import { masterWork } from './owed.js';
import { casesLine } from './owed-cases.js';
import type { CaseOwed } from './ports.js';

// @direct-test-of packages/core/src/masters/owed-cases.ts
// @direct-test-of packages/core/src/masters/owed.ts
// ISS-1536 phase 3 (REQ-110): the master's pass names each case waiting on it, and its digest moves
// with the case, so a sweep nudges a master for a case and for a new message in it.
const mine: CaseOwed = {
  id: 'c-1',
  projectId: 'p1',
  title: 'Why the preview is blank',
  why: 'waiting',
  due: false,
  messages: 2,
  sinceMs: 3 * 60_000,
};
const owed = {
  designs: [],
  designApprovals: [],
  revisions: [],
  breakdowns: [],
  triages: [],
  confirms: [],
  comments: [],
  documents: [],
  builderRuns: [],
  releaseNotes: [],
  warnedNotes: [],
  unnamedReleases: [],
  releaseMerges: [],
  releaseApprovals: [],
  releaseActs: [],
  standingActs: [],
  answers: [],
  stewardAsks: [],
  questions: [],
  landedWork: [],
  wedgedWork: [],
  marks: [],
  filings: [],
  recordings: [],
  releaseHolds: [],
  endedRunHolds: [],
  requests: [],
  carriers: [],
  intakeFailures: [],
  reviews: [],
  liveChecks: [],
  contentLanguage: 'en',
} as Parameters<typeof masterWork>[1];
const work = (cases: CaseOwed[]) =>
  masterWork([], { ...owed, cases }, 'dispatch', { held: 1, inUse: 0 });

describe('casesLine: the cases waiting on this master', () => {
  it('says nothing with no case', () => {
    expect(casesLine([])).toBe('');
    expect(casesLine(undefined)).toBe('');
  });

  it('names each case, how long it waits, and the door it is answered at', () => {
    const line = casesLine([mine, { ...mine, id: 'c-2', why: 'follow_up' }]);
    expect(line).toContain('c-1 "Why the preview is blank", waiting on you 3 min');
    expect(line).toContain('c-2 "Why the preview is blank", its follow-up time has come');
    expect(line).toContain('cases/<caseId>/messages');
  });

  it("a case unmoved a day on the room agent's seat is put back to the one who agreed it (ISS-2283 c141, adminhub 6e4c2bad)", () => {
    const line = casesLine([{ ...mine, why: 'stalled', sinceMs: 30 * 3_600_000 }]);
    expect(line).toContain("still on the room agent's seat, unmoved 30 h");
    expect(line).toContain('put it again to the one who agreed it, in a place they read');
    expect(line).toContain('who was asked, where and when');
    expect(casesLine([mine])).not.toContain('put it again');
  });

  it('a case on the asker or room agent seat names the overtaken close, one waiting on the master does not (ISS-2432 c12)', () => {
    for (const why of ['stalled', 'follow_up'] as const) {
      expect(casesLine([{ ...mine, why }])).toContain('"overtaken":{"evidence":');
    }
    expect(casesLine([mine])).not.toContain('overtaken');
  });

  it('is in the nudge, counts as owed, and moves the digest with the case', () => {
    const none = work([]);
    const one = work([mine]);
    expect(one.nudge).toContain('c-1');
    expect(none.nudge).not.toContain('c-1');
    expect(one.owed).toBe(none.owed + 1);
    expect(one.digest).not.toBe(none.digest);
    expect(work([{ ...mine, messages: 3 }]).digest).not.toBe(one.digest);
    expect(work([{ ...mine, sinceMs: 9 * 60_000 }]).digest).toBe(one.digest);
  });
});

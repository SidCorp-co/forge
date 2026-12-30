import { describe, expect, it } from 'vitest';
import { admissibleLine } from './admissible-line.js';
import { masterWork } from './owed.js';
import { holdEnds } from './owed-held.js';
import { issueLine, workLines } from './work-lines.js';

// ISS-1893: an issue a decision of the master holds is listed with the hold as data, never offered to
// build, never dropped: the count, the digest and the line all carry it.
// @direct-test-of packages/core/src/masters/admissible-line.ts
// @direct-test-of packages/core/src/masters/work-lines.ts
// @direct-test-of packages/core/src/masters/owed.ts

const FREE = { held: 3, inUse: 0 };
const hold = {
  decision: 'Wait for ISS-9.',
  why: 'a deploy freeze',
  until: '2026-12-30',
  condition: null,
  by: 'agent:m1',
};
const row = (id: string, priority: string, held = false) =>
  ({
    issueId: id,
    issueKey: `ISS-${id}`,
    projectId: 'p',
    title: null,
    description: null,
    priority,
    category: null,
    status: 'open',
    ageMinutes: 1,
    relations: [],
    mergedAt: null,
    branch: null,
    pullRequests: [],
    ...(held ? { hold } : {}),
  }) as Parameters<typeof masterWork>[0][number];
const none = {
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

describe('a held row on the master line', () => {
  it('a held non-critical row is listed with decision, why, end and who, apart from the rows to build', () => {
    const line = admissibleLine([row('1', 'high'), row('2', 'medium', true)], FREE);
    expect(line).toContain('1 admissible issue is open for you to build');
    expect(line).toContain('1 open issue is held by your own decision and stays on your line');
    for (const word of [
      'ISS-2',
      '(medium)',
      'Wait for ISS-9.',
      'a deploy freeze',
      'until 2026-12-30',
      'by agent:m1',
    ]) {
      expect(line).toContain(word);
    }
    expect(line).toContain('supersede it');
    expect(line).toContain('park the issue');
  });

  it('says a standing hold needs no new record, and a new one names its waiter again (ISS-2283 c135)', () => {
    const line = admissibleLine([row('2', 'medium', true)], FREE);
    expect(line).toContain('one whose reason stands, its date still to come, needs no new record');
    expect(line).toContain('says again whom or what it waits on (`waits on <who>`');
    expect(line).toContain('only the newest decision is read');
    expect(line).not.toContain('record which on the issue');
  });

  it('a conditional hold names its condition; a hold with none names that', () => {
    expect(holdEnds({ ...hold, until: null, condition: 'ISS-5 ships' })).toBe('while ISS-5 ships');
    expect(holdEnds({ ...hold, until: null })).toBe('with no end named');
  });

  it('a master with only held rows counts them admissible: not idle, and the line offers none to build', () => {
    const work = masterWork([row('2', 'medium', true)], none, 'direct', FREE);
    expect(work.admissible).toBe(1);
    expect(work.owedLine).toContain('held by your own decision');
    expect(work.owedLine).not.toContain('open for you to build');
  });

  it('a held row waits for no run slot: full slots do not turn a held-only line into a slot wait', () => {
    const work = masterWork([row('2', 'medium', true)], none, 'direct', { held: 1, inUse: 1 });
    expect(work.owedLine).not.toContain('run slot');
  });

  it('a hold lapsing, being lifted or superseded moves the digest, so the master is woken to read it', () => {
    const held = masterWork([row('2', 'medium', true)], none, 'direct', FREE).digest;
    const plain = masterWork([row('2', 'medium')], none, 'direct', FREE).digest;
    expect(plain).not.toBe(held);
    expect(issueLine(row('2', 'medium', true))).toContain('|held:until 2026-12-30');
    expect(workLines([row('2', 'medium')], none, false)[0]).not.toContain('|held');
  });
});

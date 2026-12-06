import { beforeEach, describe, expect, it } from 'vitest';
import { masterWork } from './owed.js';
import { workLines } from './work-lines.js';
import { forgetWorkLines, rememberWorkLines, workLinesAt } from './work-lines-seen.js';

// @direct-test-of packages/core/src/masters/work-lines-seen.ts

const FREE = { held: 1, inUse: 0 };
const none = {
  designs: [],
  designApprovals: [],
  revisions: [],
  breakdowns: [],
  triages: [],
  confirms: [],
  comments: [] as { issueKey: string; commentId: string }[],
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
  questions: [] as { id: string; on: string | null }[],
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

const issue = (issueId: string) =>
  ({
    issueId,
    issueKey: `ISS-${issueId}`,
    projectId: 'p',
    title: null,
    description: null,
    priority: null,
    category: null,
    status: 'open',
    ageMinutes: 1,
    relations: [],
    mergedAt: null,
    branch: null,
    pullRequests: [],
  }) as Parameters<typeof masterWork>[0][number];

const standing = [issue('a')];
const before = workLines(standing, none, false);

describe('a delta nudge (ISS-1632, REQ-122 BC-2)', () => {
  beforeEach(forgetWorkLines);

  it('an unchanged board says nothing new and carries none of the standing method', () => {
    const full = masterWork(standing, none, 'dispatch', FREE);
    const delta = masterWork(standing, none, 'dispatch', FREE, before);
    expect(delta.digest).toBe(full.digest);
    expect(delta.nudge).toBe('Pass. Nothing is new since your last pass.');
    expect(full.nudge.length).toBeGreaterThan(1000);
  });

  it('a one-comment delta is a few lines, naming only the new comment', () => {
    const owed = { ...none, comments: [{ issueKey: 'ISS-9', commentId: 'c1' }] };
    const { nudge } = masterWork(standing, owed, 'dispatch', FREE, before);
    expect(nudge).toContain('ISS-9 comment c1');
    expect(nudge).not.toContain('admissible');
    expect(nudge.length).toBeLessThan(900);
  });

  it('names a new issue, an owner answer and a freed run slot, each alone', () => {
    const issueNudge = masterWork([issue('a'), issue('b')], none, 'dispatch', FREE, before).nudge;
    expect(issueNudge).toContain('ISS-b');
    expect(issueNudge).not.toContain('ISS-a ');
    const answer = {
      ...none,
      answers: [{ questionId: 'q1', outcome: null }],
    } as unknown as Parameters<typeof masterWork>[1];
    expect(masterWork(standing, answer, 'dispatch', FREE, before).owed).toBe(1);
    const full = workLines(standing, none, true);
    const freed = masterWork(standing, none, 'direct', FREE, full).nudge;
    expect(freed).toContain('admissible issue');
    expect(freed).not.toContain('hand every build part');
  });

  it('a standing item named last pass is not new', () => {
    const owed = { ...none, comments: [{ issueKey: 'ISS-9', commentId: 'c1' }] };
    const had = workLines(standing, owed, false);
    expect(masterWork(standing, owed, 'dispatch', FREE, had).nudge).toBe(
      'Pass. Nothing is new since your last pass.',
    );
  });

  it('remembers the lines a digest was composed over, and knows none it never saw', () => {
    rememberWorkLines('p', 'd1', before);
    expect(workLinesAt('p', 'd1')).toEqual(before);
    expect(workLinesAt('p', 'zz')).toBeNull();
    expect(workLinesAt('other', 'd1')).toBeNull();
  });
});

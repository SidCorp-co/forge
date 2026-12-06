import { describe, expect, it } from 'vitest';
import { masterWork } from './owed.js';
import { type MasterJudged, nudgeDue } from './verdict.js';
import { addedSince, workLines } from './work-lines.js';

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

/** What the master is told and whether core starts a pass, for a board that gained `board` since `before`. */
function wake(
  admissible: Parameters<typeof masterWork>[0],
  owed: Parameters<typeof masterWork>[1],
  slots = FREE,
  seen = before,
) {
  const work = masterWork(admissible, owed, 'direct', slots, seen);
  const added = addedSince(seen, workLines(admissible, owed, slots.inUse >= slots.held)).size;
  const verdict = nudgeDue(
    {
      work: {
        admissible: admissible.length,
        owed: work.owed,
        liveChecks: 0,
        waits: [],
        poolWaits: false,
        jobPanes: 0,
      },
      limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
      nudge: {
        digest: work.digest,
        last: { digest: 'old', agoSeconds: 0 },
        since: 'ran',
        added,
        heldSeconds: 0,
      },
    } as unknown as MasterJudged,
    false,
  );
  return { nudge: work.nudge, pass: verdict.due };
}

describe('a new thing wakes the master, one test per kind (ISS-1632, REQ-122 BC-2)', () => {
  it('a new issue', () => {
    const w = wake([issue('a'), issue('b')], none);
    expect(w.pass).toBe(true);
    expect(w.nudge).toContain('ISS-b');
  });

  it('a new comment, beside one already seen', () => {
    const first = { issueKey: 'ISS-9', commentId: 'c1' };
    const seen = workLines(standing, { ...none, comments: [first] }, false);
    const w = wake(
      standing,
      { ...none, comments: [first, { issueKey: 'ISS-9', commentId: 'c2' }] },
      FREE,
      seen,
    );
    expect(w.pass).toBe(true);
    expect(w.nudge).toContain('ISS-9 comment c2');
    expect(w.nudge).not.toContain('comment c1');
  });

  it('a freed run slot, a child run ending', () => {
    const full = workLines(standing, none, true);
    const w = wake(standing, none, FREE, full);
    expect(w.pass).toBe(true);
    expect(w.nudge).toContain('admissible issue');
  });

  it('an owner answer, named with what it did, beside one already seen', () => {
    const answered = (...ids: string[]) =>
      ({
        ...none,
        answers: ids.map((questionId) => ({ issueKey: 'ISS-7', questionId, outcome: null })),
      }) as unknown as Parameters<typeof masterWork>[1];
    const seen = workLines(standing, answered('q1'), false);
    const w = wake(standing, answered('q1', 'q2'), FREE, seen);
    expect(w.pass).toBe(true);
    expect(w.nudge).toContain('ISS-7 question q2');
    expect(w.nudge).not.toContain('question q1');
  });

  it('a CI result landing on an issue is a change to it, named', () => {
    const withPr = (checks: object) =>
      [{ ...issue('a'), pullRequests: [{ headSha: 'abc', checks }] }] as Parameters<
        typeof masterWork
      >[0];
    const running = withPr({ total: 2, success: 1, failure: 0, pending: 1 });
    const seen = workLines(running, none, false);
    const done = withPr({ total: 2, success: 2, failure: 0, pending: 0 });
    const w = wake(done, none, FREE, seen);
    expect(w.pass).toBe(true);
    expect(w.nudge).toContain('ISS-a');
    const still = wake(running, none, FREE, seen);
    expect(still.pass).toBe(false);
  });

  it('nothing new, or work that only left, wakes nobody', () => {
    expect(wake(standing, none).pass).toBe(false);
    expect(wake([], none).pass).toBe(false);
  });
});

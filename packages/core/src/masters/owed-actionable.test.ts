import { describe, expect, it } from 'vitest';
import { masterWork, type Owed } from './owed.js';
import { actionableOwed } from './owed-actionable.js';
import { type MasterJudged, masterVerdict, nudgeDue } from './verdict.js';
import { workLines } from './work-lines.js';

// @direct-test-of packages/core/src/masters/owed-actionable.ts

const FREE = { held: 1, inUse: 0 };
const empty = {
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
} as unknown as Owed;

const notMine = {
  ...empty,
  triages: [{ key: 'FB-1', proposed: 's1', act: 'route' }],
  ruleFindings: [{ slug: 'r1', firstSeen: '2026-12-01' }],
} as unknown as Owed;

describe('only work the master can act on is its work (ISS-1632)', () => {
  it('a missing-permission item and an owner-held finding are not owed work', () => {
    const work = masterWork([], actionableOwed(notMine), 'dispatch', FREE);
    expect(work.owed).toBe(0);
    expect(workLines([], actionableOwed(notMine), false)).toEqual([]);
  });

  it('a triage the credential can accept or a fresh one stays owed', () => {
    const mine = {
      ...empty,
      triages: [{ key: 'FB-2' }, { key: 'FB-3', proposed: 's', act: 'accept' }],
    } as unknown as Owed;
    expect(actionableOwed(mine).triages).toHaveLength(2);
  });

  it('an unchanged board has no nudge text at all', () => {
    const owed = {
      ...empty,
      comments: [{ issueKey: 'ISS-9', commentId: 'c1' }],
    } as unknown as Owed;
    const before = workLines([], owed, false);
    expect(masterWork([], owed, 'dispatch', FREE, before).nudge).toBe('');
  });

  it('a project whose only owed items are not its own gets no placement and no wake', () => {
    const work = masterWork([], actionableOwed(notMine), 'dispatch', FREE);
    const base = {
      standing: 'running',
      restarting: null,
      terminal: true,
      work: {
        admissible: 0,
        owed: work.owed,
        liveChecks: 0,
        waits: [],
        poolWaits: false,
        jobPanes: 0,
      },
      limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
      nudge: { digest: work.digest, last: null, since: 'ran' },
      conversation: { id: null, transcript: 'absent', elsewhere: 'none' },
    };
    const record = { runnerStatus: 'online', exclusive: false, passOpen: false, archivedAt: null };
    const placed = masterVerdict(
      { ...base, pane: 'absent' } as unknown as MasterJudged,
      record as never,
    );
    expect(placed).toMatchObject({ act: 'withhold', reason: 'nothing_owed' });
    expect(nudgeDue({ ...base, pane: 'alive' } as unknown as MasterJudged, false).due).toBe(false);
  });
});

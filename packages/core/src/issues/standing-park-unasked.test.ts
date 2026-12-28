// @direct-test-of packages/core/src/issues/standing.ts
// @direct-test-of packages/core/src/issues/standing-park.ts
// @direct-test-of packages/core/src/masters/owed-stale.ts
// ISS-2283 c118 (FB-1684): SidChat's brief of 28 December 2026 listed 45 rows parked for a person's
// decision as work no person owes an answer on, while each one's standing read "asked in Needs you"
// with no question open. Planted red: the standing said asked for any park, and the brief offered
// `on_hold` for it.
import type { IssueStatus } from '@forge/contracts/issue-machine';
import { saidDisagreements } from '@forge/contracts/said';
import { describe, expect, it } from 'vitest';
import { staleWorkLine } from '../masters/owed-stale.js';
import { deriveIssueStanding, type IssueStandingInput } from './standing.js';

const now = new Date('2026-12-28T04:00:00Z');
const parkedAt = new Date('2026-12-27T04:00:00Z');

const park = (over: Partial<IssueStandingInput>): IssueStandingInput => ({
  status: 'needs_info' as IssueStatus,
  leftStatus: 'open',
  designOnly: false,
  holdsDependents: false,
  waitingKind: 'needs_decision',
  merged: false,
  mergedSinceReopen: false,
  step: null,
  stepStartedAt: null,
  lease: null,
  inFlight: false,
  runLive: false,
  owesAnswer: false,
  blockedBy: [],
  blocks: [],
  criteria: { total: 0, met: 0, failing: 0, skipped: 0 },
  requirement: null,
  module: null,
  feedback: [],
  branch: null,
  headSha: null,
  owner: null,
  touchedAt: parkedAt,
  releaseApproval: false,
  releaseNoted: true,
  releaseHold: null,
  writers: ['Chuong Le'],
  admins: [],
  withheld: null,
  statusSince: parkedAt,
  master: 'serves',
  judge: 'self',
  now,
  ...over,
});
const standing = (input: IssueStandingInput) => {
  const s = deriveIssueStanding(input);
  expect(saidDisagreements(s)).toEqual([]);
  return s;
};

describe('a park for a decision nobody was asked: the standing and the brief agree (c118)', () => {
  it('a dated decision naming the person makes it theirs until that date', () => {
    const s = standing(
      park({
        decision: {
          at: new Date('2026-12-27T05:00:00Z'),
          why: "waits on anh Thanh's look on TestFlight 0.13.0 (9)",
          until: new Date('2026-12-30T04:00:00Z'),
          condition: null,
        },
      }),
    );
    expect(s.waitingOn).toMatchObject({ kind: 'person', who: 'anh Thanh' });
    expect(s.waitingOn.rule).toContain('waits on anh Thanh until 2026-12-30');
    expect(s.waitingOn.rule).not.toContain('asked in Needs you');
  });

  it('with no question and no decision, it says nobody has been asked and names the act left', () => {
    const s = standing(park({}));
    expect(s.waitingOn.rule).toBe('parked at needs_info: nobody has been asked yet');
    expect(s.waitingOn).toMatchObject({
      kind: 'master',
      act: 'ask the person, or record whom it waits on and until when',
    });
  });

  it('a park on a resource the master supplies, and a park whose question is open, read as before', () => {
    expect(standing(park({ waitingKind: 'needs_resource' })).waitingOn.rule).not.toContain(
      'nobody has been asked',
    );
    expect(standing(park({ owesAnswer: true })).waitingOn.rule).toContain('asked in Needs you');
  });

  it('the brief names the ask for the unasked park, never "no person owes" nor on_hold, and keeps the resource park the master\'s', () => {
    const row = (key: string, parkUnasked: boolean) => ({
      issueId: key,
      key,
      status: 'needs_info',
      hours: 24,
      lastActivityAt: parkedAt.toISOString(),
      holder: 'the project master',
      parkUnasked,
    });
    const unasked = staleWorkLine([row('ISS-26', true)]);
    expect(unasked).toContain('nobody has been asked (ISS-26 24 h at `needs_info`)');
    expect(unasked).toContain('put the question to that person');
    expect(unasked).not.toContain('no person owes an answer');
    expect(unasked).not.toContain('on_hold');
    expect(staleWorkLine([row('ISS-40', false)])).toContain('so each is yours to move now');
  });
});

import { saidDisagreements } from '@forge/contracts/said';
// @direct-test-of packages/core/src/issues/standing.ts
// FB-104: a draft read "Waits on A project writer" — dev's ISS-146..148 and REQ-17 — naming nobody,
// so a reader could not tell who that was or whether anyone was. A person's turn now names the
// project's writers, or says that no person holds write and where an admin grants it.
// ISS-687 (REQ-68 BC-4, BC-6): no issue asks its reader to act. Judge K163 read the Issues list's
// Needs you group asking "You · take on or drop", "You · resume once", "You · answer a question" and
// "You · make a decision"; a draft and a resume are the master's now, and an answer owed names nobody.

import type { IssueStatus } from '@forge/contracts/issue-machine';
import { describe, expect, it } from 'vitest';
import {
  deriveIssueStanding as deriveIssueStanding_,
  type IssueStandingInput,
} from './standing.js';

/** Every sentence the producer said agrees with the English beside it (`saidDisagreements`). */
const checked = <T>(v: T): T => {
  expect(saidDisagreements(v)).toEqual([]);
  return v;
};
const deriveIssueStanding = ((...a: Parameters<typeof deriveIssueStanding_>) =>
  checked(deriveIssueStanding_(...a))) as typeof deriveIssueStanding_;

const now = new Date('2026-10-07T10:00:00Z');

const input = (status: IssueStatus, writers: string[]): IssueStandingInput => ({
  status,
  leftStatus: null,
  designOnly: false,
  holdsDependents: false,
  waitingKind: null,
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
  touchedAt: now,
  releaseApproval: false,
  releaseNoted: true,
  releaseHold: null,
  writers,
  admins: [],
  withheld: null,
  statusSince: now,
  master: 'serves',
  judge: 'self',
  now,
});

// the park's question is open: a park nobody was asked reads otherwise (`standing-park.ts`, ISS-2283 c118)
const parked = (writers: string[], waitingKind: string) => ({
  ...input('needs_info', writers),
  waitingKind,
  owesAnswer: true,
});

// ISS-687 round 2 (judge run 6c6e24b4 at dev.485): four parked rows still read "orchestrator, qa ·
// answer a question" and ISS-643's page "Orchestrator and QA must answer the question". An issue a
// person owes an answer waits on the answer, naming no person and no act; the question is asked in
// Needs you, on the item it is about. Planted red by putting back the holders' names and the act.
describe('a question a person owes reads as the answer the issue waits on, naming no one', () => {
  it.each([
    ['needs_answer', 'An answer'],
    ['needs_decision', 'A decision'],
    ['needs_resource', 'A resource'],
  ])('a needs_info park (%s) waits on %s, queued, with no act and no name', (kind, owed) => {
    const s = deriveIssueStanding(parked(['Ana', 'Bo'], kind));
    expect(s.attentionGroup).toBe('queued');
    expect(s.waitingOn).toMatchObject({ kind: 'answer', who: owed, act: '' });
    expect(JSON.stringify(s.waitingOn)).not.toMatch(/Ana|Bo\b|answer a question|make a decision/);
  });

  it('a question a run asked waits on an answer, never on the writers', () => {
    const s = deriveIssueStanding({ ...input('in_progress', ['Ana']), owesAnswer: true });
    expect(s.attentionGroup).toBe('queued');
    expect(s.waitingOn).toMatchObject({ kind: 'answer', who: 'An answer', act: '' });
  });

  it('a run that parked it on_hold with a question waits on an answer too', () => {
    const s = deriveIssueStanding({
      ...input('on_hold', ['Ana']),
      owesAnswer: true,
      park: { reason: 'which plan applies?', byAgent: true },
    });
    expect(s.waitingOn).toMatchObject({ kind: 'answer', who: 'An answer', act: '' });
  });

  it('reads stuck where nobody holds write, the rule saying where it is granted, still naming no act', () => {
    const s = deriveIssueStanding(parked([], 'needs_answer'));
    expect(s.attentionGroup).toBe('stuck');
    expect(s.waitingOn).toMatchObject({ kind: 'answer', who: 'An answer', act: '' });
    expect(s.waitingOn.rule).toContain('no person holds project.write');
  });

  it('falls overdue as the answer being due, never as someone who owed it', () => {
    const since = new Date('2026-09-01T10:00:00Z');
    const s = deriveIssueStanding({ ...parked(['Ana'], 'needs_answer'), statusSince: since });
    expect(s.attentionGroup).toBe('stuck');
    expect(s.times.stuck?.code).toBe('overdue');
    expect(s.times.stuck?.reason).toMatch(/^An answer was due by \d{4}-\d{2}-\d{2}\.$/);
  });
});

describe('a question asked of one member names that member as who owes the answer (ISS-1978)', () => {
  it.each([
    ['a run asked it', { ...input('in_progress', ['Ana', 'Bo']), owesAnswer: true }],
    ['a park asked it', parked(['Ana', 'Bo'], 'needs_answer')],
  ])('%s: queued on the member by name, with no act', (_, base) => {
    const s = deriveIssueStanding({ ...base, askedOf: 'Tung' });
    expect(s.attentionGroup).toBe('queued');
    expect(s.waitingOn).toMatchObject({ kind: 'person', who: 'Tung', act: '' });
    expect(JSON.stringify(s.waitingOn)).not.toMatch(/Ana|Bo\b/);
  });

  it('names no one where the question is asked of no member in particular', () => {
    const s = deriveIssueStanding({
      ...input('in_progress', ['Ana']),
      owesAnswer: true,
      askedOf: null,
    });
    expect(s.waitingOn).toMatchObject({ kind: 'answer', who: 'An answer' });
  });
});

describe("a draft and a resume are the master's, never a person's (REQ-68)", () => {
  it('a draft waits on the master to take it on or drop it, whoever may admit', () => {
    const s = deriveIssueStanding(input('draft', ['Ana']));
    expect(s.attentionGroup).toBe('queued');
    expect(s.waitingOn).toMatchObject({
      kind: 'master',
      who: 'Master',
      act: 'take on or drop',
      rule: 'a draft is not work until the master takes it on',
    });
  });

  it('a draft with no writer on the project still waits on the master, not on nobody', () => {
    expect(deriveIssueStanding(input('draft', [])).waitingOn.kind).toBe('master');
  });

  it('an issue a person paused waits on the master to resume it', () => {
    const s = deriveIssueStanding(input('on_hold', ['Ana']));
    expect(s.attentionGroup).toBe('paused');
    expect(s.waitingOn).toMatchObject({ kind: 'master', act: 'resume it' });
  });

  it.each([
    ['a hold the answer named', { hold: { reason: 'the fix round is queued', blockedBy: null } }],
    ['a resume nobody recorded', { hold: null, resume: null }],
    ['a staged resume', { hold: null, resume: { kind: 'staged' } }],
    ['no status to return to', { hold: null, resume: { kind: 'no_left_status' } }],
  ])('a park answered with %s waits on the master to resume it once', (_, answered) => {
    const s = deriveIssueStanding({
      ...input('needs_info', ['Ana']),
      answered: answered as NonNullable<IssueStandingInput['answered']>,
    });
    expect(s.attentionGroup).not.toBe('needs_you');
    expect(s.waitingOn.kind).toBe('master');
  });
});

// R-12: every draft behind a live blocks edge read "You · take on or drop", inflating Waiting on you
describe('a draft behind a live blocker', () => {
  const blocker = {
    id: 'b1',
    key: 'ISS-3',
    title: 'The blocker',
    status: 'in_progress' as const,
    merged: false,
    mergedSinceReopen: false,
    step: null,
    holds: true,
  };

  it('waits on its blocker first', () => {
    const s = deriveIssueStanding({ ...input('draft', ['Ana']), blockedBy: [blocker] });
    expect(s.attentionGroup).toBe('stuck');
    expect(s.waitingOn).toMatchObject({ kind: 'issue', who: 'ISS-3', ref: 'ISS-3' });
  });

  it("is the master's turn again once the blocker no longer holds", () => {
    const s = deriveIssueStanding({
      ...input('draft', ['Ana']),
      blockedBy: [{ ...blocker, holds: false }],
    });
    expect(s.waitingOn).toMatchObject({ kind: 'master', act: 'take on or drop' });
  });
});

// ISS-687 c1, c3: whatever the issue owes, its row asks no reader to act on it.
describe('no issue asks its reader to act', () => {
  const statuses: IssueStatus[] = [
    'draft',
    'open',
    'approved',
    'in_progress',
    'needs_info',
    'on_hold',
    'reopen',
    'awaiting_release',
    'closed',
    'dropped',
  ];
  it.each(statuses)('a %s issue groups no Needs you and names no "You"', (status) => {
    for (const extra of [{}, { owesAnswer: true }, { waitingKind: 'needs_decision' }]) {
      const s = deriveIssueStanding({ ...input(status, ['Ana']), ...extra });
      expect(s.attentionGroup).not.toBe('needs_you');
      expect(s.waitingOn.kind).not.toBe('you');
      expect(s.waitingOn.who).not.toBe('You');
    }
  });
});

describe('a hold that waits on someone other than the master', () => {
  it('a kept hold stated on a person is no member’s Needs you, and names the people who may answer', () => {
    for (const waitsOn of ['person', 'ba', 'peer'] as const) {
      const s = deriveIssueStanding({
        ...input('needs_info', ['Ana', 'Bao']),
        answered: {
          hold: { reason: 'Tuyen has not confirmed the columns', waitsOn },
          resume: { kind: 'held' },
        } as NonNullable<IssueStandingInput['answered']>,
      });
      expect(s.waitingOn.kind, waitsOn).toBe('person');
      expect(s.waitingOn.says.who.key, waitsOn).not.toBe('issues.standing.who.supply');
    }
  });

  it('a kept hold naming the orchestrator stays the reader’s to supply', () => {
    const s = deriveIssueStanding({
      ...input('needs_info', ['Ana']),
      answered: {
        hold: { reason: 'the orchestrator mints the role' },
        resume: { kind: 'held' },
      } as NonNullable<IssueStandingInput['answered']>,
    });
    expect(s.waitingOn.says.who.key).toBe('issues.standing.who.supply');
  });

  it('an agent hold that says the BA answers waits on a person, not the master', () => {
    const s = deriveIssueStanding({
      ...input('on_hold', ['Ana']),
      park: { reason: 'Held until 2026-12-23 or until BA tuyendtb answers', byAgent: true },
    });
    expect(s.waitingOn.kind).toBe('person');
    const plain = deriveIssueStanding({
      ...input('on_hold', ['Ana']),
      park: { reason: 'retry after the deploy', byAgent: true },
    });
    expect(plain.waitingOn.kind).toBe('master');
  });
});

describe('a kept hold names only the one it waits on (ISS-1936)', () => {
  const kept = (hold: object, over: Partial<IssueStandingInput> = {}) =>
    deriveIssueStanding({
      ...input('needs_info', ['Ana', 'Bao']),
      projectOwner: 'Chuong',
      answered: { hold, resume: { kind: 'held' } } as NonNullable<IssueStandingInput['answered']>,
      ...over,
    });

  it('a stated BA, person or peer is named as that party, never as the people who write', () => {
    for (const waitsOn of ['ba', 'person', 'peer'] as const) {
      const s = kept({ reason: 'Tuyen has not confirmed the columns', waitsOn });
      expect(s.waitingOn.kind, waitsOn).toBe('person');
      expect(JSON.stringify(s.waitingOn), waitsOn).not.toMatch(/Ana|Bao|Chuong/);
    }
  });

  it('a stated owner waits on the owner alone, not on every writer', () => {
    const s = kept({ reason: 'The owner has not signed the budget', waitsOn: 'owner' });
    expect(s.waitingOn.kind).toBe('person');
    expect(JSON.stringify(s.waitingOn)).toMatch(/Chuong/);
    expect(JSON.stringify(s.waitingOn)).not.toMatch(/Ana|Bao/);
  });

  it('a designer or customer in the words alone is that party’s wait, not a question for every member', () => {
    for (const reason of [
      'The designer has not sent the final mockup',
      'The customer has not replied',
    ]) {
      const s = kept({ reason });
      expect(s.waitingOn.kind, reason).toBe('person');
      expect(s.waitingOn.says.who.key, reason).not.toBe('issues.standing.who.supply');
      expect(JSON.stringify(s.waitingOn), reason).not.toMatch(/Ana|Bao|Chuong/);
    }
  });
});

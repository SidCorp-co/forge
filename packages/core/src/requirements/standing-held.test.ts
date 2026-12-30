// The move into delivery is never asked while its own gate would refuse it (ISS-1084, FB-561):
// agenfold REQ-18 read as waiting on the master to start delivery while its check was owed.
// @direct-test-of packages/core/src/requirements/standing-held.ts
import { saidDisagreements } from '@forge/contracts/said';
import { describe, expect, it } from 'vitest';
import { deriveStanding as deriveStanding_, type StandingIssue } from './standing.js';

/** Every sentence the producer said agrees with the English beside it (`saidDisagreements`). */
const checked = <T>(v: T): T => {
  expect(saidDisagreements(v)).toEqual([]);
  return v;
};
const deriveStanding = ((...a: Parameters<typeof deriveStanding_>) =>
  checked(deriveStanding_(...a))) as typeof deriveStanding_;

const at = (iso: string) => new Date(iso);

const issue = (n: number, status: string, changedSincePlan: boolean): StandingIssue => ({
  id: `i${n}`,
  displayId: `ISS-${n}`,
  title: `Issue ${n}`,
  status,
  tone: 'neutral',
  updatedAt: at('2026-09-20T00:00:00Z'),
  closedAt: status === 'closed' ? at('2026-09-21T00:00:00Z') : null,
  changedSincePlan,
  parkedOn: null,
});

const input = (issues: StandingIssue[]) => ({
  status: 'agreed' as const,
  owner: { id: 'u1', name: 'Ba', kind: 'human' as const },
  viewer: null,
  revisions: [
    {
      revision: 3,
      state: 'current' as const,
      authorId: 'u1',
      authorName: 'Ba',
      authorKind: 'human' as const,
      authorAgency: 'human' as const,
      createdAt: at('2026-09-25T00:00:00Z'),
      proposedAt: at('2026-09-25T01:00:00Z'),
      decidedAt: at('2026-09-26T00:00:00Z'),
    },
  ],
  currentRevision: 3,
  criteria: [],
  issues,
  issueCriteria: [],
  openSuggestionKinds: [],
  stalePins: [],
  staleContractPins: [],
  unapprovedDesigns: [] as { flow: string; title: string; designStatus: string | null }[],
  feedback: { open: 0, untriaged: [] },
  judge: 'self' as 'self' | 'independent' | null,
  agreedAt: at('2026-09-01T00:00:00Z'),
  release: null,
  updatedAt: at('2026-09-26T00:00:00Z'),
  statusSince: at('2026-09-26T00:00:00Z'),
  master: 'serves' as const,
  now: at('2026-09-28T00:00:00Z'),
});

describe('an agreed requirement whose issues shipped and whose criteria all pass', () => {
  const bc = (n: number) => ({
    id: `c${n}`,
    code: `BC-${n}`,
    body: `rule ${n}`,
    sinceRevision: 1,
    retiredRevision: null,
  });
  const traced = (issue: number, bcN: number, verdict: 'pass' | 'fail' | null) => ({
    issueId: `i${issue}`,
    n: bcN,
    requirementCriterionId: `c${bcN}`,
    verdict,
    verdictAt: verdict ? at('2026-09-22T00:00:00Z') : null,
    identity: verdict ? ({ kind: 'commit', sha: 'f'.repeat(40) } as const) : null,
    byBuilder: false,
    authored: true,
    recordedAt: verdict ? at('2026-09-22T00:00:00Z') : null,
  });
  /** The live build, read to hold the commit every verdict here names: only a checked one counts. */
  const liveBuild = {
    sha: 'f'.repeat(40),
    holds: new Map([['f'.repeat(40), true]]),
    runtimes: new Map(),
    unanswered: new Map(),
  };
  // ISS-1084 (FB-561, agenfold REQ-18): the move into delivery is never asked while its gate
  // would refuse it; the standing names the act that clears the gate instead, at its door
  const held = (h: { questions: number; person: boolean; unchecked: boolean }, lastTry = null) =>
    deriveStanding({
      ...input([issue(1, 'closed', false), issue(2, 'closed', false)]),
      criteria: [bc(1), bc(3), bc(5)],
      issueCriteria: [traced(1, 1, 'pass'), traced(1, 3, 'pass'), traced(2, 5, 'pass')],
      judge: 'independent',
      liveBuild,
      deliveryHold: { ...h, lastTry },
    });

  it('never asks the move into delivery while a question about it stands open: the master answers it', () => {
    const s = held({ questions: 2, person: false, unchecked: true });
    expect(s.waitingOn.act).not.toBe('move it into delivery');
    expect(s.waitingOn).toMatchObject({ who: 'Master', act: 'answer 2 questions' });
    expect(s.waitingOn.rule).toContain('POST /api/questions/:id/answer');
  });

  it("a question a person owes is that person's to answer", () => {
    const s = held({ questions: 1, person: true, unchecked: false });
    expect(s.waitingOn.act).toBe('answer its question');
    expect(s.waitingOn.who).not.toBe('Master');
  });

  it("never asks the move while the steward's check is owed: it waits on the steward, naming its runs", () => {
    const s = held({ questions: 0, person: false, unchecked: true });
    expect(s.waitingOn).toMatchObject({ who: 'Steward', act: 'finish its check' });
    expect(s.waitingOn.rule).toContain('steward-runs?subject=');
  });

  it('says the last check failed and when the next one starts, due then (ISS-2096 c29, FB-1678)', () => {
    const lastTry = {
      state: 'failed' as const,
      at: '2026-09-27T22:00:00.000Z',
      why: 'intake_check: the turn did not finish: timeout',
      retryAt: '2026-09-27T23:00:00.000Z',
    };
    const s = held({ questions: 0, person: false, unchecked: true }, lastTry as never);
    expect(s.waitingOn).toMatchObject({
      who: 'Steward',
      act: 'try its check again from 2026-09-27T23:00:00.000Z',
      dueAt: '2026-09-27T23:00:00.000Z',
    });
    expect(s.waitingOn.rule).toContain(
      'last check ended failed at 2026-09-27T22:00:00.000Z: intake_check: the turn did not finish: timeout',
    );
    expect(s.waitingOn.rule).toContain('steward-runs?subject=');
  });

  it('asks the move once nothing of the check holds it', () => {
    expect(held({ questions: 0, person: false, unchecked: false }).waitingOn.act).toBe(
      'move it into delivery',
    );
  });
});

describe('a requirement a live decision holds', () => {
  const req158 = (
    decision: { until: Date | null; condition: string | null },
    now = at('2026-12-30T03:30:00Z'),
  ) =>
    deriveStanding({
      ...input([{ ...issue(2334, 'dropped', false), displayId: 'ISS-2334' }]),
      status: 'in_delivery',
      revisions: [
        {
          ...(input([]).revisions[0] as ReturnType<typeof input>['revisions'][number]),
          revision: 1,
          createdAt: at('2026-12-27T19:45:51Z'),
          proposedAt: at('2026-12-27T19:46:00Z'),
          decidedAt: at('2026-12-27T19:54:41Z'),
        },
      ],
      currentRevision: 1,
      agreedAt: at('2026-12-27T19:54:41Z'),
      updatedAt: at('2026-12-30T02:50:09Z'),
      statusSince: at('2026-12-27T22:50:31Z'),
      decision: {
        at: at('2026-12-30T02:59:40Z'),
        why: 'An issue serves one requirement and ISS-2276 serves REQ-151, so the fold cannot carry the trace.',
        ...decision,
      },
      now,
    });
  const condition =
    '2027-01-06: if no requirement verdict has been recorded by then, undo the drop of ISS-2334 (issues.undo) and remove c56-c62 from ISS-2276';
  const overdueWords = /\bnow\b|overdue/i;

  it('reads the decision first, as the reversedWhen REQ-158 carried, with no overdue wording', () => {
    const s = req158({ until: null, condition });
    expect(s.waitingOn.act).toMatch(
      /^held by a decision while 2027-01-06: if no requirement verdict/,
    );
    expect(s.waitingOn.act).toMatch(/…; then break down$/);
    expect(s.waitingOn.act).not.toMatch(overdueWords);
    expect(s.waitingOn.rule).not.toMatch(overdueWords);
    expect(s.waitingOn.rule).toContain(`a decision holds it while ${condition}`);
    expect(s.waitingOn.dueAt).toBeNull();
    expect(s.times.stuck).toBeNull();
    expect(s.attentionGroup).not.toBe('overdue');
    expect(s.tasks.find((t) => t.kind === 'breakdown')).toMatchObject({ overdue: false });
    expect(s.times.actClass).toBe('master_plan');
  });

  it('reads a dated decision as until that date', () => {
    const s = req158({ until: at('2027-01-06T00:00:00Z'), condition: null });
    expect(s.waitingOn.act).toBe('held by a decision until 2027-01-06; then break down');
    expect(s.waitingOn.act).not.toMatch(overdueWords);
  });

  it('says break down now and overdue again once the decision lapses', () => {
    const s = req158(
      { until: at('2027-01-06T00:00:00Z'), condition: null },
      at('2027-01-07T00:00:00Z'),
    );
    expect(s.waitingOn.act).toBe('break down now; overdue since 2026-12-29');
    expect(s.tasks.find((t) => t.kind === 'breakdown')).toMatchObject({ overdue: true });
  });

  it('lapses a condition at the date it names, as REQ-90 read (ISS-2096 c34)', () => {
    const req90 = 'ISS-1885 is landed and live, or 2026-12-24, whichever comes first';
    const before = req158({ until: null, condition: req90 }, at('2026-12-23T23:00:00Z'));
    expect(before.waitingOn.act).toMatch(/^held by a decision while ISS-1885 is landed/);
    expect(before.waitingOn.act).not.toMatch(overdueWords);
    const after = req158({ until: null, condition: req90 });
    expect(after.waitingOn.act).toBe('break down now; overdue since 2026-12-29');
    expect(after.waitingOn.rule).not.toContain('a decision holds it');
    const lapsed = req158({ until: null, condition }, at('2027-01-07T00:00:00Z'));
    expect(lapsed.waitingOn.act).toBe('break down now; overdue since 2026-12-29');
  });
});

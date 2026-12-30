// @direct-test-of packages/core/src/requirements/standing-read.ts
// @direct-test-of packages/core/src/requirements/list-rows.ts
// ISS-2304: a read of waits alone reads no proof of a `TURN_BEFORE_PROOF` row, so its wait must not move with it.
import { describe, expect, it } from 'vitest';
import {
  deriveStanding,
  type StandingInput,
  type StandingIssue,
  TURN_BEFORE_PROOF,
} from './standing.js';
import type { LiveBuildHolds } from './standing-identity.js';

const at = (iso: string) => new Date(iso);
const JUDGED = 'a'.repeat(40);

const issue = (n: number, status: string): StandingIssue => ({
  id: `i${n}`,
  displayId: `ISS-${n}`,
  title: `Issue ${n}`,
  status,
  tone: 'neutral',
  updatedAt: at('2026-11-07T00:00:00Z'),
  closedAt: status === 'closed' ? at('2026-11-07T00:00:00Z') : null,
  changedSincePlan: false,
  plannedRevision: 1,
  parkedOn: null,
});

const bc = (n: number) => ({
  id: `c${n}`,
  code: `BC-${n}`,
  body: `rule ${n}`,
  sinceRevision: 1,
  retiredRevision: null,
});

const traced = (issueN: number, n: number, verdict: 'pass' | 'fail') => ({
  issueId: `i${issueN}`,
  n,
  requirementCriterionId: `c${n}`,
  verdict,
  verdictAt: at('2026-11-08T01:00:00Z'),
  identity: { kind: 'commit', sha: JUDGED } as const,
  byBuilder: false,
  authored: true,
  recordedAt: at('2026-11-08T01:00:00Z'),
});

const live: LiveBuildHolds = {
  sha: JUDGED,
  holds: new Map([[JUDGED, true]]),
  runtimes: new Map(),
  unanswered: new Map(),
};

const PROOF = {
  issueCriteria: [traced(1, 1, 'pass'), traced(2, 2, 'fail')],
  requirementVerdicts: [
    {
      id: 'v1',
      requirementCriterionId: 'c1',
      verdict: 'pass' as const,
      verdictAt: at('2026-11-08T01:00:00Z'),
      note: null,
      evidence: [],
      commit: JUDGED,
      authored: true,
    },
  ],
  liveBuild: live,
} satisfies Partial<StandingInput>;

const BARE = {
  issueCriteria: [],
  requirementVerdicts: [],
  liveBuild: null,
} satisfies Partial<StandingInput>;

function inputOf(over: Partial<StandingInput>): StandingInput {
  return {
    status: 'accepted',
    owner: { id: 'u1', name: 'Ba', kind: 'human' },
    viewer: null,
    revisions: [
      {
        revision: 1,
        state: 'current',
        authorId: 'u1',
        authorName: 'Ba',
        authorKind: 'human',
        authorAgency: 'human',
        createdAt: at('2026-11-01T00:00:00Z'),
        proposedAt: at('2026-11-01T00:00:00Z'),
        decidedAt: at('2026-11-01T00:00:00Z'),
      },
    ],
    currentRevision: 1,
    criteria: [bc(1), bc(2)],
    issues: [issue(1, 'closed'), issue(2, 'in_progress')],
    issueCriteria: [],
    openSuggestionKinds: [],
    stalePins: [],
    staleContractPins: [],
    unapprovedDesigns: [],
    feedback: { open: 0, untriaged: [] },
    judge: 'independent',
    agreedAt: at('2026-11-01T00:00:00Z'),
    release: null,
    updatedAt: at('2026-11-08T01:00:00Z'),
    statusSince: at('2026-11-07T00:00:00Z'),
    master: 'serves',
    now: at('2026-11-20T00:00:00Z'),
    ...over,
  };
}

const waitOf = (input: StandingInput) => {
  const s = deriveStanding(input);
  return { attentionGroup: s.attentionGroup, waitingOn: s.waitingOn, times: s.times };
};

const CASES: [string, Partial<StandingInput>][] = [
  ['as it stands', {}],
  ['with feedback to triage', { feedback: { open: 2, untriaged: ['FB-7'] } }],
  ['with no owner', { owner: null }],
  ['with no master serving', { master: 'none', runnerBound: false }],
  [
    'held by a decision',
    {
      decision: {
        at: at('2026-11-10T00:00:00Z'),
        why: 'waits on the owner',
        until: null,
        condition: null,
      },
    },
  ],
];

describe('a requirement whose turn is decided before any proof', () => {
  for (const status of TURN_BEFORE_PROOF) {
    for (const [label, over] of CASES) {
      it(`${status}, ${label}: waits the same with its proof and without`, () => {
        const viewer = { userId: 'u1', canWrite: true, canSignOff: true };
        expect(waitOf(inputOf({ status: status as never, ...over, ...BARE }))).toEqual(
          waitOf(inputOf({ status: status as never, ...over, ...PROOF })),
        );
        expect(waitOf(inputOf({ status: status as never, viewer, ...over, ...BARE }))).toEqual(
          waitOf(inputOf({ status: status as never, viewer, ...over, ...PROOF })),
        );
      });
    }
  }

  it('a delivered one reads its proof, so it is no status of the set', () => {
    expect(TURN_BEFORE_PROOF.has('delivered')).toBe(false);
    expect(waitOf(inputOf({ status: 'delivered', ...BARE }))).not.toEqual(
      waitOf(inputOf({ status: 'delivered', ...PROOF })),
    );
  });
});

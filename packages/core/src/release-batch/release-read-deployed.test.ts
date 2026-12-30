// @direct-test-of packages/core/src/release-batch/release-read-views.ts
// ISS-2188: a project declaring no production environment reads "Released, not deployed", never live.
import { describe, expect, it } from 'vitest';
import {
  liveEnvironmentOf,
  type Part,
  releasedNotDeployedLabel,
  type Shared,
  servedVersionOf,
  summaryOf,
} from './release-read-views.js';

const part = (state: Part['state']): Part => ({
  version: '0.1.0',
  runId: 'r1',
  state,
  issueIds: [],
  openedAt: null,
  releasedAt: null,
  attempts: [],
  commit: null,
  approvals: [],
  gates: [],
  verification: null,
  cuts: [],
  continuedAs: null,
  naming: null,
  unapproved: null,
  mergeSteps: null,
  landedOn: null,
  shippedFailing: null,
  tag: null,
  draftApproval: null,
  draftDecidable: false,
});

const shared = (deployable?: boolean): Shared => ({
  projectId: 'p1',
  ownerDeploys: false,
  current: null,
  required: false,
  viewer: { userId: 'u1', agency: 'human', isAdmin: true, mayApprove: true },
  approvers: [],
  admins: ['Ada'],
  policy: {
    strict: true,
    gates: {
      agree: false,
      revisions: false,
      breakdown: false,
      admit: false,
      accept: false,
      designs: false,
      triage: true,
    },
    releaseApproval: false,
  },
  facts: {
    issues: new Map(),
    requirements: new Map(),
    cutters: new Map(),
    judge: null,
    judgedOn: null,
    released: null,
    landing: null,
    served: null,
  },
  contentLanguage: 'en',
  provider: null,
  changeRequestLinks: [],
  mergeStates: new Map(),
  ...(deployable === undefined ? {} : { deployable }),
});

describe('a release of a project with no production environment (ISS-2188)', () => {
  it('reads released, not deployed, once shipped', () => {
    const s = summaryOf(part('shipped'), shared(false));
    expect(s.state).toBe('shipped');
    expect(s.deployed).toBe(false);
    expect(s.stateLabel).toBe('Released, not deployed');
  });

  it('reads as before where production is declared, where that is unknown, and for a draft', () => {
    expect(summaryOf(part('shipped'), shared(true))).toMatchObject({
      deployed: true,
      stateLabel: null,
    });
    expect(summaryOf(part('shipped'), shared())).toMatchObject({
      deployed: true,
      stateLabel: null,
    });
    expect(summaryOf(part('draft'), shared(false)).stateLabel).toBeNull();
    expect(releasedNotDeployedLabel('draft', false)).toBeNull();
  });

  // FB-1421: a draft beside a shipped release on a project that declares production
  it('reads deployed only once shipped there: a draft, an abort, a failure or a landing is not', () => {
    expect(summaryOf(part('shipped'), shared(true)).deployed).toBe(true);
    for (const state of ['draft', 'aborted', 'failed', 'landed', 'in_progress'] as const) {
      expect(summaryOf(part(state), shared(true)).deployed, state).toBe(false);
    }
  });

  it("serves no version and names no environment a person's home calls live, from the same declaration", () => {
    // the shipped release of a no-production project, however it was recorded: production serves nothing
    expect(servedVersionOf(false, '0.5.0')).toBeNull();
    expect(servedVersionOf(true, '0.5.0')).toBe('0.5.0');
    expect(liveEnvironmentOf('shipped', false)).toBeNull();
    expect(liveEnvironmentOf('shipped', true)).toBe('production');
    expect(liveEnvironmentOf('shipped', undefined)).toBe('production');
    expect(liveEnvironmentOf('landed', false)).toBe('testing');
  });
});

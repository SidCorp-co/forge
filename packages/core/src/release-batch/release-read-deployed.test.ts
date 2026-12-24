// @direct-test-of packages/core/src/release-batch/release-read-views.ts
// ISS-2188: a shipped release of a project that declares no production environment shipped by its landing
// alone, so its summary reads "Released, not deployed" and never live; a project declaring one reads as before.
import { describe, expect, it } from 'vitest';
import {
  type Part,
  releasedNotDeployedLabel,
  type Shared,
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
});

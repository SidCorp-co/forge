/**
 * @direct-test-of packages/core/src/standing/master-owed.ts
 * @direct-test-of packages/core/src/issues/standing-held.ts
 */
import type { ItemStanding } from '@forge/contracts/steward';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveIssueStanding, type IssueStandingInput } from '../issues/standing.js';

// J31 at dev.1183: ISS-2337, held until 2026-12-31, was parked on_hold and the next brief named it.
const heldAt = new Date('2026-12-29T13:37:38Z');
const parkedAt = new Date('2026-12-29T22:04:27Z');
const decision = {
  id: 'bbba8208',
  issueId: 'iss-2337',
  at: heldAt,
  actorType: 'agent',
  actorId: 'master',
  decision: 'hold',
  why: 'waits on chuongld for the key',
  until: new Date('2026-12-31T12:00:00Z'),
  condition: null,
};

const state = vi.hoisted(() => ({ items: [] as unknown[], decisions: [] as unknown[] }));
vi.mock('./read.js', () => ({ openStandingsUnnoted: async () => state.items }));
vi.mock('../issues/index.js', () => ({ reasonedDecisionsOn: async () => state.decisions }));
vi.mock('../comments/index.js', () => ({ reasonedDecisionsOnItems: async () => [] }));
vi.mock('../feedback/index.js', () => ({ ownMovesOf: async () => new Map() }));
vi.mock('../db/client.js', () => ({ db: { execute: async () => [] } }));
vi.mock('../requirements/index.js', async () => import('../lib/held-by-decision.js'));

const { masterStandingsOwed } = await import('./master-owed.js');

function parkedItem(now: Date): ItemStanding {
  const input = {
    status: 'on_hold',
    leftStatus: 'open',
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
    park: { reason: 'Waits on chuongld for the key; re-read on the 31st', byAgent: true },
    blockedBy: [],
    blocks: [],
    criteria: { total: 1, met: 0, failing: 0, skipped: 0 },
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
    writers: [],
    admins: [],
    withheld: null,
    decision,
    statusSince: parkedAt,
    master: 'serves',
    judge: 'self',
    now,
  } satisfies IssueStandingInput;
  const s = deriveIssueStanding(input);
  return {
    subject: { kind: 'issue', id: decision.issueId, key: 'ISS-2337' },
    title: 'parked behind a decision',
    group: s.attentionGroup,
    waitingOn: s.waitingOn,
    note: null,
    ...s.times,
  } as ItemStanding;
}

describe('a dated decision written before an on_hold park keeps the issue off the brief (ISS-2283 c113)', () => {
  afterEach(() => vi.useRealTimers());

  const compose = async (now: Date) => {
    vi.useFakeTimers({ now, toFake: ['Date'] });
    state.items = [parkedItem(now)];
    state.decisions = [decision];
    return masterStandingsOwed('p');
  };

  it('names no act on it while the decision holds, and lists it held by that decision', async () => {
    const owed = await compose(new Date('2026-12-29T22:05:46Z'));
    expect(owed.acts.map((a) => a.subject.key)).not.toContain('ISS-2337');
    expect(owed.heldIssues.has(decision.issueId)).toBe(true);
    expect(owed.holds.get(decision.issueId)?.why).toBe(decision.why);
  });

  it('names it as waiting on the master once the date passes', async () => {
    const owed = await compose(new Date('2026-12-31T13:00:00Z'));
    expect(owed.acts.map((a) => a.subject.key)).toContain('ISS-2337');
    expect(owed.heldIssues.has(decision.issueId)).toBe(false);
  });
});

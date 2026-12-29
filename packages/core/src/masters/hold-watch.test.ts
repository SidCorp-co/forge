import { beforeEach, describe, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ before: [] as string[] }));
vi.mock('./work-lines-seen.js', () => ({ workLinesAt: async () => seen.before }));
vi.mock('./carried.js', () => ({ withHandover: async (work: unknown) => work }));
vi.mock('./ports.js', () => ({ mastersPorts: () => ({ idleStretch: async () => stretch }) }));
const stretch = { idleSince: '2026-12-26T11:00:00Z', minutes: 75 };

import type { MasterFacts } from '@forge/contracts/master-verdict';
import { eventsNamed, versionsNamed, waitsOnEvent, watchHolds } from './hold-watch.js';
import type { Admissible, Owed } from './owed.js';
import { judgedWorkOf, workOf } from './owed-compose.js';
import { withHolds } from './owed-held.js';
import { idleOwed } from './owed-idle.js';
import type { EventWatched, IssueHold, ReleaseWatched } from './ports.js';
import { judged, masterVerdict } from './verdict.js';
import { workLines } from './work-lines.js';

// @direct-test-of packages/core/src/masters/service.ts
// @direct-test-of packages/core/src/masters/admissible-line.ts

const owedNone = {
  ...{ designs: [], designApprovals: [], revisions: [], breakdowns: [], triages: [] },
  ...{ confirms: [], comments: [], documents: [], builderRuns: [], releaseNotes: [] },
  ...{ warnedNotes: [], unnamedReleases: [], releaseMerges: [], releaseApprovals: [] },
  ...{ releaseActs: [], standingActs: [], answers: [], stewardAsks: [], questions: [] },
  ...{ landedWork: [], wedgedWork: [], marks: [], filings: [], recordings: [] },
  ...{ releaseHolds: [], endedRunHolds: [], requests: [], carriers: [], intakeFailures: [] },
  ...{ reviews: [], liveChecks: [], contentLanguage: 'en' },
} as unknown as Owed;

const row = (n: number): Admissible =>
  ({
    issueId: `id-${n}`,
    issueKey: `ISS-${n}`,
    projectId: 'p',
    title: null,
    priority: 'medium',
    status: 'open',
    relations: [],
    pullRequests: [],
  }) as unknown as Admissible;

const rows = [row(35), row(36), row(37)];
const onRelease: IssueHold = {
  decision: 'Hold for the release.',
  why: '0.28.0 waits on approval',
  until: null,
  condition: '0.28.0 shipped or aborted',
  by: 'agent:m1',
};
const standings = (hold: IssueHold) => ({
  heldIssues: new Set(rows.map((r) => r.issueId)),
  holds: new Map(rows.map((r) => [r.issueId, hold])),
});
const release = (open: boolean): ReleaseWatched[] => [
  { version: '0.28.0', state: open ? 'running' : 'released', open },
];

const idlePast = {
  noWorkForSeconds: 7200,
  pane: { doing: 'idle', lastEvent: 'stop', lastEventAgoSeconds: 7200 },
  children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
};

async function sweep(
  hold: IssueHold,
  releases: ReleaseWatched[],
  pane: 'alive' | 'absent',
  idle: unknown = null,
  events: EventWatched[] = [],
) {
  const watched = watchHolds(standings(hold), releases, events);
  const line = withHolds(
    rows.filter((r) => !watched.heldIssues.has(r.issueId)),
    rows.filter((r) => watched.heldIssues.has(r.issueId)),
    watched,
  );
  const composed = { admissibleNow: line, owedNow: owedNone, mode: 'direct' as const };
  const read = await workOf(
    { ...composed, slots: { held: 2, inUse: 0 }, waits: [] },
    'p',
    'digest-before',
    false,
  );
  const facts = {
    ...{ restarting: null, terminal: true, standing: 'proceed', pane, serversReadable: true },
    capability: pane === 'alive' ? 'current' : null,
    work: { admissible: 0, owed: 0, liveChecks: 0, waits: [], poolWaits: false, jobPanes: 0 },
    conversation: { id: 'c', transcript: 'present', elsewhere: 'none' },
    ...{ placement: null, holding: { kind: 'nothing' }, turn: { kind: 'in_turn', what: 'x' } },
    idle: idle ?? {
      noWorkForSeconds: null,
      pane: { doing: 'idle', lastEvent: 'stop', lastEventAgoSeconds: 0 },
      children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
    },
    limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
    nudge: { digest: 'x', last: { digest: 'digest-before', agoSeconds: 700 }, since: 'ran' },
  } as unknown as MasterFacts;
  const record = { runnerStatus: 'online', exclusive: false, passOpen: false, archivedAt: null };
  return { read, verdict: masterVerdict(judged(facts, judgedWorkOf(read)), record) };
}

describe('FB-1536: every row held on one open release wakes no master on the sweep', () => {
  beforeEach(() => {
    seen.before = workLines(rows, owedNone, false);
  });

  it('a kept pane is not nudged when the only change is the holds the master wrote on 0.28.0', async () => {
    const { read, verdict } = await sweep(onRelease, release(true), 'alive');
    expect(verdict).toMatchObject({ act: 'keep', nudge: false });
    expect(read.waiting).toBe(3);
    expect(read.added).toBe(0);
    expect(read.work.nudge).toContain('waits on release 0.28.0 (running)');
  });

  it('an absent master is not placed while the release it waits on is still open', async () => {
    const { verdict } = await sweep(onRelease, release(true), 'absent');
    expect(verdict).toMatchObject({ act: 'withhold', reason: 'nothing_owed' });
  });

  it('the release settling lapses every hold and wakes the master with the rows to build', async () => {
    seen.before = workLines(
      rows.map((r) => ({ ...r, hold: onRelease })),
      owedNone,
      false,
    );
    const { read, verdict } = await sweep(onRelease, release(false), 'alive');
    expect(read.waiting).toBe(0);
    expect(read.added).toBe(3);
    expect(verdict).toMatchObject({ act: 'keep', nudge: true });
    expect(read.work.nudge).toContain('3 admissible issues are open for you to build');
    const placed = await sweep(onRelease, release(false), 'absent');
    expect(placed.verdict).toMatchObject({ act: 'place' });
  });

  it('a condition naming no release of the project still counts, as before', async () => {
    const vague = { ...onRelease, condition: 'the owner answers' };
    const { read, verdict } = await sweep(vague, release(true), 'alive');
    expect(read.waiting).toBe(0);
    expect(verdict).toMatchObject({ act: 'keep', nudge: true });
  });

  it('a hold dated to come still counts as before: placed for, and named by the idle line', async () => {
    const dated = { ...onRelease, condition: null, until: '2026-12-30' };
    const { read, verdict } = await sweep(dated, [], 'absent');
    expect(read.waiting).toBe(0);
    expect(verdict).toMatchObject({ act: 'place' });
    const owed = await idleOwed(
      'p',
      rows.map((r) => ({ ...r, hold: dated })),
    );
    expect(owed[0]?.top.key).toBe('ISS-35');
  });

  it('a board held whole on an open release waits: its idle pane is not retired', async () => {
    const { verdict } = await sweep(onRelease, release(true), 'alive', idlePast);
    expect(verdict.act).not.toBe('retire');
    expect(verdict).toMatchObject({ act: 'keep', nudge: false });
  });
});

describe('versionsNamed and the idle line', () => {
  it('reads each version a condition names, as a release record spells it', () => {
    expect(versionsNamed('v0.28.0 shipped or 0.4.0-dev.1152 aborted.')).toEqual([
      '0.28.0',
      '0.4.0-dev.1152',
    ]);
    expect(versionsNamed('ISS-5 ships')).toEqual([]);
    expect(versionsNamed(null)).toEqual([]);
  });

  it('owes no idle nudge when every row waits on an open release, and names a takeable one otherwise', async () => {
    const watch = [{ what: 'release 0.28.0', state: 'running', open: true }];
    const held = rows.map((r) => ({ ...r, hold: { ...onRelease, watch } }));
    expect(held.every(waitsOnEvent)).toBe(true);
    expect(await idleOwed('p', held)).toEqual([]);
    const owed = await idleOwed('p', [...held, row(38)]);
    expect(owed[0]?.top.key).toBe('ISS-38');
  });
});

describe('FB-1543: a hold names the question, case or variable it waits on, and wakes on the first to happen', () => {
  const waitsOn = {
    ...onRelease,
    condition:
      'question 583e9932 answered, or variable SID_SSO_CLIENT_ID set, or case cc104a54 due',
  };
  const pending: EventWatched[] = [
    { what: 'question 583e9932', state: 'open', open: true },
    { what: 'variable SID_SSO_CLIENT_ID', state: 'not set', open: true },
    { what: 'case cc104a54', state: 'due 2026-12-27 03:00Z', open: true },
  ];
  beforeEach(() => {
    seen.before = workLines(rows, owedNone, false);
  });

  it('reads each event a condition names', () => {
    expect(eventsNamed(waitsOn.condition)).toEqual({
      question: ['583e9932'],
      case: ['cc104a54'],
      variable: ['SID_SSO_CLIENT_ID'],
      secret: [],
      merge: [],
      branch: [],
      issue: [],
    });
    expect(eventsNamed('the owner answers')).toEqual({
      ...{ question: [], case: [], variable: [], secret: [], merge: [], branch: [], issue: [] },
    });
  });

  it('while none has happened the master is neither placed nor nudged, and the line says what it waits on', async () => {
    const absent = await sweep(waitsOn, [], 'absent', null, pending);
    expect(absent.verdict).toMatchObject({ act: 'withhold', reason: 'nothing_owed' });
    const { read, verdict } = await sweep(waitsOn, [], 'alive', null, pending);
    expect(verdict).toMatchObject({ act: 'keep', nudge: false });
    expect(read.work.nudge).toContain('waits on question 583e9932 (open)');
    expect(read.work.nudge).toContain('`variable <KEY> set`');
  });

  it('one of them happening lapses the hold and places the master with the rows', async () => {
    const answered = pending.map((e, i) =>
      i === 0 ? { ...e, state: 'answered', open: false } : e,
    );
    const { verdict } = await sweep(waitsOn, [], 'absent', null, answered);
    expect(verdict).toMatchObject({ act: 'place' });
  });
});

describe('FB-1623, FB-1628: a hold names a secret it waits on, or a variable in one environment', () => {
  const onSecret = { ...onRelease, condition: 'secret ops/flexcore-ghcr-read stored' };
  const onVariable = { ...onRelease, condition: 'variable SID_SSO_CLIENT_ID set in production' };
  const secret = (stored: boolean): EventWatched[] => [
    {
      what: 'secret ops/flexcore-ghcr-read',
      state: stored ? 'stored' : 'not stored',
      open: !stored,
    },
  ];
  const variable = (set: boolean): EventWatched[] => [
    {
      what: 'variable SID_SSO_CLIENT_ID in production',
      state: set ? 'set' : 'not set',
      open: !set,
    },
  ];
  beforeEach(() => {
    seen.before = workLines(rows, owedNone, false);
  });

  it('reads the secret by scope and name, and the variable with its environment', () => {
    expect(eventsNamed(onSecret.condition).secret).toEqual(['ops/flexcore-ghcr-read']);
    expect(eventsNamed(onVariable.condition).variable).toEqual(['SID_SSO_CLIENT_ID in production']);
    expect(eventsNamed('variable SID_SSO_CLIENT_ID set').variable).toEqual(['SID_SSO_CLIENT_ID']);
  });

  it('a secret not stored places no master and nudges none; its line names it, never a value', async () => {
    const absent = await sweep(onSecret, [], 'absent', null, secret(false));
    expect(absent.verdict).toMatchObject({ act: 'withhold', reason: 'nothing_owed' });
    const { read, verdict } = await sweep(onSecret, [], 'alive', null, secret(false));
    expect(verdict).toMatchObject({ act: 'keep', nudge: false });
    expect(read.work.nudge).toContain('waits on secret ops/flexcore-ghcr-read (not stored)');
    expect(read.work.nudge).toContain('`secret <scope>/<name> stored`');
    expect(read.work.nudge).toContain('`variable <KEY> set in <environment>`');
  });

  it('storing the secret, or setting the variable in its environment, places the master', async () => {
    expect((await sweep(onSecret, [], 'absent', null, secret(true))).verdict).toMatchObject({
      act: 'place',
    });
    const unset = await sweep(onVariable, [], 'absent', null, variable(false));
    expect(unset.verdict).toMatchObject({ act: 'withhold', reason: 'nothing_owed' });
    expect((await sweep(onVariable, [], 'absent', null, variable(true))).verdict).toMatchObject({
      act: 'place',
    });
  });
});

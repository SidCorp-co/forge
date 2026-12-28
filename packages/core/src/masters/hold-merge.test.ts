import { beforeEach, describe, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ before: [] as string[] }));
vi.mock('./work-lines-seen.js', () => ({ workLinesAt: async () => seen.before }));
vi.mock('./carried.js', () => ({ withHandover: async (work: unknown) => work }));

import type { MasterFacts } from '@forge/contracts/master-verdict';
import { heldHostEventsOf } from '../execution-ports-held-host.js';
import { eventsNamed, waitsOnEvent, watchHolds, watchWords } from './hold-watch.js';
import type { Owed } from './owed.js';
import { heldApart, judgedWorkOf, workOf } from './owed-compose.js';
import type { EventWatched, IssueHold, ReleaseHoldOwed } from './ports.js';
import { judged, masterVerdict } from './verdict.js';
import { workLines } from './work-lines.js';

// @direct-test-of packages/core/src/masters/owed-release-gate.ts
// @direct-test-of packages/core/src/execution-ports-cases.ts

const owedNone = {
  ...{ designs: [], designApprovals: [], revisions: [], breakdowns: [], triages: [] },
  ...{ confirms: [], comments: [], documents: [], builderRuns: [], releaseNotes: [] },
  ...{ warnedNotes: [], unnamedReleases: [], releaseMerges: [], releaseApprovals: [] },
  ...{ releaseActs: [], standingActs: [], answers: [], stewardAsks: [], questions: [] },
  ...{ landedWork: [], wedgedWork: [], marks: [], filings: [], recordings: [] },
  ...{ releaseHolds: [], endedRunHolds: [], requests: [], carriers: [], intakeFailures: [] },
  ...{ reviews: [], liveChecks: [], contentLanguage: 'en' },
} as unknown as Owed;

const gateRow: ReleaseHoldOwed = {
  issueId: 'id-57',
  key: 'ISS-57',
  code: 'RELEASE_PROMOTION_REQUEST_UNNAMED',
  waitingFor: 'the promotion change request to be named',
};
const catalogHold: IssueHold = {
  decision: 'Wait for the owner to merge the promotion.',
  why: 'only the owner may merge into release/production',
  until: null,
  condition: 'release/production moves from 63634c3f (owner merges merge request !351)',
  by: 'agent:m1',
};
const still: EventWatched[] = [
  { what: 'merge 351', said: 'merge request !351', state: 'open, read 01:00Z', open: true },
  {
    what: 'branch release/production@63634c3f',
    said: 'branch release/production moves from 63634c3f',
    state: 'still at 63634c3f, read 01:00Z',
    open: true,
  },
];
const merged = still.map((e) => ({ ...e, state: 'merged, read 02:00Z', open: false }));

async function sweep(hold: IssueHold, events: EventWatched[], pane: 'alive' | 'absent') {
  const standings = {
    heldIssues: new Set([gateRow.issueId]),
    holds: new Map([[gateRow.issueId, hold]]),
  };
  const watched = watchHolds(standings, [], events);
  const owedNow = { ...owedNone, ...heldApart([gateRow], watched) };
  const read = await workOf(
    { admissibleNow: [], owedNow, mode: 'direct', slots: { held: 2, inUse: 0 }, waits: [] },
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
    idle: {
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

describe('FB-1661: a hold names a merge or a branch move, read on the source host', () => {
  it('reads both forms, the Catalog FE wording included, beside the older ones', () => {
    expect(eventsNamed(catalogHold.condition)).toMatchObject({
      merge: ['351'],
      branch: ['release/production@63634c3f'],
    });
    expect(eventsNamed('branch main moves from ABCDEF1 or pull request #12 merged')).toMatchObject({
      merge: ['12'],
      branch: ['main@abcdef1'],
    });
    expect(eventsNamed('the owner merges it')).toMatchObject({ merge: [], branch: [] });
  });
});

describe('FB-1484, FB-1661: a release-gate row held by the master is held, not owed, until its hold lapses', () => {
  beforeEach(() => {
    seen.before = workLines([], { ...owedNone, releaseHolds: [gateRow] }, false);
  });

  it('while the merge request is open no master is placed or nudged, and the line says what it waits on', async () => {
    const absent = await sweep(catalogHold, still, 'absent');
    expect(absent.verdict).toMatchObject({ act: 'withhold', reason: 'nothing_owed' });
    const { read, verdict } = await sweep(catalogHold, still, 'alive');
    expect(verdict).toMatchObject({ act: 'keep', nudge: false });
    expect(read.work.owed).toBe(0);
    seen.before = [];
    const brief = (await sweep(catalogHold, still, 'alive')).read.work.owedLine;
    expect(brief).toContain('held by your own decision, so no act is owed');
    expect(brief).toContain('waits on merge request !351 (open, read 01:00Z)');
    expect(brief).toContain('`merge request <number> merged`');
    expect(brief).not.toContain('on a hold whose act is yours');
  });

  it('a hold dated to come reads as held too', async () => {
    const dated = { ...catalogHold, condition: null, until: '2026-12-30 00:00Z' };
    const { read, verdict } = await sweep(dated, [], 'absent');
    expect(verdict).toMatchObject({ act: 'withhold', reason: 'nothing_owed' });
    expect(read.work.owed).toBe(0);
  });

  it('the merge lapses the hold and places exactly one master with the row owed again', async () => {
    seen.before = workLines([], owedNone, false);
    const placed = await sweep(catalogHold, merged, 'absent');
    expect(placed.verdict).toMatchObject({ act: 'place' });
    expect(placed.read.work.owed).toBe(1);
    expect(placed.read.work.owedLine).toContain('on a hold whose act is yours (ISS-57');
    seen.before = placed.read.lines as string[];
    const again = await sweep(catalogHold, merged, 'alive');
    expect(again.verdict).toMatchObject({ act: 'keep', nudge: false });
  });
});

describe('FB-1661: a repository Forge cannot read is said, never read as no change', () => {
  const named = { merge: ['351'], branch: ['release/production@63634c3f'] };
  const now = new Date('2026-12-28T01:00:00Z');
  const hostOf = (cr: object, head: string) =>
    (async () => ({
      fullName: 'sid/catalog-fe',
      words: { sigil: '!' },
      readChangeRequest: async () => cr,
      branchHead: async () => head,
    })) as never;

  it('reads a merged request and a moved branch as happened', async () => {
    const read = await heldHostEventsOf(
      'p',
      named,
      now,
      hostOf({ state: 'merged', mergedAt: '2026-12-28T00:59:00Z' }, '9f0e1d2c3b'),
    );
    expect(read).toEqual([
      expect.objectContaining({ what: 'merge 351', open: false, state: 'merged, read 01:00Z' }),
      expect.objectContaining({
        what: 'branch release/production@63634c3f',
        open: false,
        state: 'moved to 9f0e1d2c, read 01:00Z',
      }),
    ]);
    const open = await heldHostEventsOf(
      'p',
      named,
      now,
      hostOf({ state: 'opened', mergedAt: null }, '63634c3fab'),
    );
    expect(open.every((e) => e.open && !e.unread)).toBe(true);
  });

  it('a host that cannot be reached is said with why, and holds no row quiet', async () => {
    const refused = (async () => {
      throw new Error('this project has no active source host binding');
    }) as never;
    const read = await heldHostEventsOf('p', named, now, refused);
    expect(read.every((e) => e.open && e.unread?.includes('no active source host'))).toBe(true);
    const watched = watchHolds(
      { heldIssues: new Set(['id-57']), holds: new Map([['id-57', catalogHold]]) },
      [],
      read,
    );
    const hold = watched.holds.get('id-57') as IssueHold;
    expect(watched.heldIssues.has('id-57')).toBe(true);
    expect(waitsOnEvent({ hold })).toBe(false);
    expect(watchWords(hold)).toContain('Forge cannot read merge request 351');
    expect(watchWords(hold)).toContain('no wake comes by itself');
  });
});

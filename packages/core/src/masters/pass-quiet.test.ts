import { describe, expect, it, vi } from 'vitest';

vi.mock('./carried.js', () => ({ withHandover: async (work: unknown) => work }));

import type { MasterFacts } from '@forge/contracts/master-verdict';
import { watchHolds } from './hold-watch.js';
import type { Admissible, Owed } from './owed.js';
import { pendingWork } from './owed-cache.js';
import { judgedWorkOf, workOf } from './owed-compose.js';
import { type FinishedPass, passesQuiet, quietOf, withInterval } from './pass-read.js';
import { judged, masterVerdict } from './verdict.js';

// @direct-test-of packages/core/src/masters/service.ts

const owedNone = {
  ...{ designs: [], designApprovals: [], revisions: [], breakdowns: [], triages: [] },
  ...{ confirms: [], comments: [], documents: [], builderRuns: [], releaseNotes: [] },
  ...{ warnedNotes: [], unnamedReleases: [], releaseMerges: [], releaseApprovals: [] },
  ...{ releaseActs: [], standingActs: [], answers: [], stewardAsks: [], questions: [] },
  ...{ landedWork: [], wedgedWork: [], marks: [], filings: [], recordings: [] },
  ...{ releaseHolds: [], endedRunHolds: [], requests: [], carriers: [], intakeFailures: [] },
  ...{ reviews: [], liveChecks: [], contentLanguage: 'en' },
} as unknown as Owed;

const now = new Date('2026-12-26T12:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const pass = (digest: string, endedMinutesAgo: number, over: Partial<FinishedPass> = {}) => ({
  readDigest: digest,
  endedAt: ago(endedMinutesAgo),
  finished: true,
  dispatched: false,
  ...over,
});
const sidpeakAct = { version: '0.31.0', key: 'standing.act.promote', act: 'promote it' };
const asked = (n: number) => ({ id: `room-${n}`, on: null });

async function sweep(
  owed: Partial<Owed>,
  passes: FinishedPass[],
  read: Record<string, readonly string[]>,
  extra: {
    admissible?: Admissible[];
    poolWaits?: boolean;
    pane?: 'absent' | 'alive';
    pending?: boolean;
  } = {},
) {
  const composed = await workOf(
    {
      admissibleNow: extra.admissible ?? [],
      owedNow: { ...owedNone, ...owed },
      mode: 'direct',
      slots: { held: 2, inUse: 0 },
      waits: [],
    },
    'p',
    null,
    false,
  );
  const r = extra.pending ? pendingWork('p') : composed;
  const quiet = await passesQuiet(
    'p',
    { lines: r.lines, quiet: r.quietLines ?? new Set(), at: now },
    { passes: async () => passes, linesAt: async (_p, d) => read[d] ?? null },
  );
  const pane = extra.pane ?? 'absent';
  const facts = {
    ...{ restarting: null, terminal: true, standing: 'proceed', pane, serversReadable: true },
    capability: pane === 'alive' ? 'current' : null,
    work: { poolWaits: extra.poolWaits ?? false, jobPanes: 0 },
    conversation: { id: 'c', transcript: 'present', elsewhere: 'none' },
    ...{ placement: null, holding: { kind: 'nothing' }, turn: { kind: 'ended' } },
    idle: {
      noWorkForSeconds: null,
      pane: { doing: 'idle', lastEvent: 'stop', lastEventAgoSeconds: 0 },
      children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
    },
    limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
    nudge: { last: { digest: 'old', agoSeconds: 900 }, since: 'ran' },
  } as unknown as MasterFacts;
  const record = { runnerStatus: 'online', exclusive: false, passOpen: false, archivedAt: null };
  const judgedWork = judgedWorkOf(r, extra.pending ? undefined : quiet);
  const verdict = masterVerdict(judged(facts, { ...judgedWork, digest: r.work.digest }), record);
  return { read: r, quiet, verdict };
}

describe('FB-1507 c1: a finished pass that read everything owed places no master until something is added', () => {
  it('the owed line a finished pass read, its session gone: no session is placed; a new owed message places exactly one', async () => {
    const owed = { releaseActs: [sidpeakAct] } as Partial<Owed>;
    const first = await sweep(owed, [], {});
    expect(first.verdict).toMatchObject({ act: 'place' });
    const read = { d1: first.read.lines };
    const after = await sweep(owed, [pass('d1', 65)], read);
    expect(after.verdict).toMatchObject({ act: 'withhold', reason: 'read_by_last_pass' });
    expect(after.verdict.because).toContain('nothing was added since its last finished pass');

    const more = { ...owed, questions: [asked(1)] } as Partial<Owed>;
    const added = await sweep(more, [pass('d1', 65)], read);
    expect(added.verdict).toMatchObject({ act: 'place' });
    expect(added.quiet.sincePass).toBe(1);
  });

  it('an issue open to build, or work waiting in the pool, still places one', async () => {
    const owed = { releaseActs: [sidpeakAct] } as Partial<Owed>;
    const issue = {
      ...{ issueId: 'i1', issueKey: 'ISS-1', status: 'open', priority: 'medium' },
      ...{ relations: [], pullRequests: [], passedOver: false },
    } as unknown as Admissible;
    const base = await sweep(owed, [], {}, { admissible: [issue] });
    const read = { d1: base.read.lines };
    const building = await sweep(owed, [pass('d1', 65)], read, { admissible: [issue] });
    expect(building.verdict).toMatchObject({ act: 'place' });
    const plain = await sweep(owed, [], {});
    const pool = await sweep(owed, [pass('d1', 65)], { d1: plain.read.lines }, { poolWaits: true });
    expect(pool.verdict).toMatchObject({ act: 'place' });
  });

  it('a pass that did not finish, or whose reading is not known, never stands for a read board', async () => {
    const owed = { releaseActs: [sidpeakAct] } as Partial<Owed>;
    const read = { d1: (await sweep(owed, [], {})).read.lines };
    const cut = await sweep(owed, [pass('d1', 65, { finished: false })], read);
    expect(cut.verdict).toMatchObject({ act: 'place' });
    const unknown = await sweep(owed, [pass('gone', 65)], read);
    expect(unknown.verdict).toMatchObject({ act: 'place' });
  });
});

describe('ISS-2223 c2: three no-action passes in a row lengthen the interval, and the pass reads which', () => {
  const lines = async (n: number) =>
    (await sweep({ questions: Array.from({ length: n }, (_, i) => asked(i + 1)) }, [], {})).read
      .lines;

  it('a new owed line after three passes that each left what they read owed waits out the lengthened interval', async () => {
    const read = { d1: await lines(1), d2: await lines(2), d3: await lines(3) };
    const passes = [pass('d3', 10), pass('d2', 75), pass('d1', 140)];
    const owed = { questions: [1, 2, 3, 4].map(asked) } as Partial<Owed>;
    const held = await sweep(owed, passes, read);
    expect(held.quiet).toMatchObject({ noAction: 3, sincePass: 1 });
    expect(held.verdict).toMatchObject({ act: 'withhold', reason: 'quiet_interval' });
    expect(held.verdict.because).toContain('its last 3 passes took no action');
    expect(held.verdict.because).toContain('next wake waits 60 minutes');
    const alive = await sweep(owed, passes, read, { pane: 'alive' });
    expect(alive.verdict).toMatchObject({ act: 'keep', nudge: false });

    const later = [pass('d3', 61), pass('d2', 126), pass('d1', 191)];
    const woken = await sweep(owed, later, read);
    expect(woken.verdict).toMatchObject({ act: 'place' });
    const brief = withInterval(woken.read.work, woken.quiet);
    expect(brief.owedLine).toContain('Your last 3 passes took no action');
    expect(brief.owedLine).toContain('lengthened the interval before your next wake to 60 minutes');
  });

  it('the interval doubles with each further no-action pass, and two such passes lengthen nothing', () => {
    const at = { quiet: new Set<string>(), at: now };
    const same = ['question:q'];
    const four = quietOf(
      [1, 2, 3, 4].map((i) => pass(`d${i}`, i)),
      new Map([1, 2, 3, 4].map((i) => [`d${i}`, same])),
      { ...at, lines: same },
    );
    expect(four.interval?.seconds).toBe(2 * 60 * 60);
    const two = quietOf(
      [pass('d1', 1), pass('d2', 2)],
      new Map([
        ['d1', same],
        ['d2', same],
      ]),
      { ...at, lines: same },
    );
    expect(two).toMatchObject({ noAction: 2, interval: null });
  });

  it('a pass that dispatched, or that left a line it read no longer owed, ends the run', () => {
    const at = { quiet: new Set<string>(), at: now };
    const read = new Map([
      ['d1', ['question:a']],
      ['d2', ['question:a']],
      ['d3', ['question:a']],
    ]);
    const dispatched = quietOf(
      [pass('d3', 1), pass('d2', 2, { dispatched: true }), pass('d1', 3)],
      read,
      { ...at, lines: ['question:a'] },
    );
    expect(dispatched.noAction).toBe(1);
    const answered = quietOf([pass('d3', 1), pass('d2', 2), pass('d1', 3)], read, {
      ...at,
      lines: ['question:b'],
    });
    expect(answered.noAction).toBe(0);
  });

  it("a person's answer or message is never delayed by the lengthened interval", async () => {
    const read = { d1: await lines(1), d2: await lines(2), d3: await lines(3) };
    const passes = [pass('d3', 10), pass('d2', 75), pass('d1', 140)];
    const owed = {
      questions: [1, 2, 3].map(asked),
      answers: [{ issueKey: 'ISS-9', questionId: 'q9', outcome: null }],
    } as Partial<Owed>;
    const woken = await sweep(owed, passes, read);
    expect(woken.quiet.personWaits).toBe(true);
    expect(woken.verdict).toMatchObject({ act: 'place' });
  });
});

describe('ISS-2343 c1: a board held whole on a condition Forge reads places and nudges no master until it lapses', () => {
  const condition = 'question 583e9932 answered or variable SID_SSO_CLIENT_ID set';
  const row = {
    ...{ issueId: 'i21', issueKey: 'ISS-21', status: 'open', priority: 'high' },
    ...{ relations: [], pullRequests: [], passedOver: false },
  } as unknown as Admissible;
  const standings = {
    heldIssues: new Set(['i21']),
    holds: new Map([
      ['i21', { decision: 'Keep', why: 'waits on SSO', until: null, condition, by: null }],
    ]),
  };
  const lineOf = (variable: 'set' | 'not set') => {
    const watched = watchHolds(
      standings,
      [],
      [
        { what: 'question 583e9932', state: 'open', open: true },
        { what: 'variable SID_SSO_CLIENT_ID', state: variable, open: variable === 'not set' },
      ],
    );
    const hold = watched.holds.get('i21');
    return [hold ? { ...row, hold } : row];
  };

  it('composed or still composing, the held board places no pane and nudges none', async () => {
    const held = { admissible: lineOf('not set') };
    expect((await sweep({}, [], {}, held)).verdict).toMatchObject({ reason: 'nothing_owed' });
    const placing = await sweep({}, [], {}, { ...held, pending: true });
    expect(placing.verdict).toMatchObject({ act: 'withhold', reason: 'owed_composing' });
    const nudging = await sweep({}, [], {}, { ...held, pending: true, pane: 'alive' });
    expect(nudging.verdict).toMatchObject({ act: 'keep', nudge: false });
  });

  it('the variable set lapses the hold and places one; pool work still places one while composing', async () => {
    const lapsed = await sweep({}, [], {}, { admissible: lineOf('set') });
    expect(lapsed.verdict).toMatchObject({ act: 'place' });
    const pool = await sweep(
      {},
      [],
      {},
      { admissible: lineOf('not set'), pending: true, poolWaits: true },
    );
    expect(pool.verdict).toMatchObject({ act: 'place' });
  });
});

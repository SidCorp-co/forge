import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./carried.js', () => ({ withHandover: async (work: unknown) => work }));

import type { MasterFacts } from '@forge/contracts/master-verdict';
import type { Owed } from './owed.js';
import { type OwedCacheDeps, readMasterWorkForVerdict, resetOwedCache } from './owed-cache.js';
import type { OwedComposed } from './owed-compose.js';
import { judgedWorkOf } from './owed-compose.js';
import { type FinishedPass, passesQuiet } from './pass-read.js';
import type { RoomAskOwed } from './ports.js';
import { judged, masterVerdict } from './verdict.js';

// @direct-test-of packages/core/src/masters/owed-cache.ts

const owedNone = {
  ...{ designs: [], designApprovals: [], revisions: [], breakdowns: [], triages: [] },
  ...{ confirms: [], comments: [], documents: [], builderRuns: [], releaseNotes: [] },
  ...{ warnedNotes: [], unnamedReleases: [], releaseMerges: [], releaseApprovals: [] },
  ...{ standingActs: [], answers: [], stewardAsks: [], questions: [] },
  ...{ landedWork: [], wedgedWork: [], marks: [], filings: [], recordings: [] },
  ...{ releaseHolds: [], endedRunHolds: [], requests: [], carriers: [], intakeFailures: [] },
  ...{ reviews: [], liveChecks: [], contentLanguage: 'en' },
  releaseActs: [{ version: '0.1.0', key: 'standing.act.carrier', act: 'say what carries 0.1.0' }],
} as unknown as Owed;

const ownerLine: RoomAskOwed = {
  id: 'row-1527',
  rid: '6b33c2ee4d850e747a59c430',
  thread: 'SRkXaytCX5GWAY8BC',
  question: 'Babo?',
  sinceMs: 0,
  heard: { author: 'chuongld', messageId: 'm-1527', edit: false, basis: 'placed' },
};

const composedOf = (owed: Partial<Owed>): OwedComposed =>
  ({
    admissibleNow: [],
    owedNow: { ...owedNone, ...owed },
    mode: 'direct',
    slots: { held: 2, inUse: 0 },
    waits: [],
  }) as never;

const at = Date.parse('2026-12-29T15:27:00Z');
const pass = (minutesAgo: number): FinishedPass => ({
  readDigest: 'read-by-passes',
  endedAt: new Date(at - minutesAgo * 60_000),
  finished: true,
  dispatched: false,
});
const sixIdle = [50, 55, 60, 70, 95, 120].map(pass);

async function sweep(
  deps: OwedCacheDeps,
  read: Record<string, readonly string[]>,
  lastNudged = 'none',
) {
  const r = await readMasterWorkForVerdict('box', 'galewshot', null, false, deps);
  const quiet = await passesQuiet(
    'galewshot',
    { lines: r.lines, quiet: r.quietLines ?? new Set(), at: new Date(deps.now()) },
    { passes: async () => sixIdle, linesAt: async (_p, d) => read[d] ?? null },
  );
  const facts = {
    ...{ restarting: null, terminal: true, standing: 'proceed', pane: 'alive' },
    ...{ serversReadable: true, capability: 'current' },
    work: { poolWaits: false, jobPanes: 0 },
    conversation: { id: 'c', transcript: 'present', elsewhere: 'none' },
    ...{ placement: null, holding: { kind: 'nothing' }, turn: { kind: 'ended' } },
    idle: {
      noWorkForSeconds: null,
      pane: { doing: 'idle', lastEvent: 'stop', lastEventAgoSeconds: 0 },
      children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
    },
    limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
    // the 14:33 nudge, on the board as the passes read it
    nudge: { last: { digest: lastNudged, agoSeconds: 3200 }, since: 'ran' },
  } as unknown as MasterFacts;
  const record = { runnerStatus: 'online', exclusive: false, passOpen: false, archivedAt: null };
  const verdict = masterVerdict(
    judged(facts, { ...judgedWorkOf(r, quiet), digest: r.work.digest }),
    record,
  );
  return { lines: r.lines, digest: r.work.digest, quiet, verdict };
}

describe("ISS-2365: a person's room line placed on the project reaches its master on the next sweep", () => {
  beforeEach(resetOwedCache);

  it('six passes that dispatched nothing, then the owner writes in the bound room: the next sweep nudges the master', async () => {
    let clock = at - 60_000;
    let owed: Partial<Owed> = {};
    let asked = false;
    const compose = vi.fn(async () => composedOf(owed));
    const deps: OwedCacheDeps = {
      compose,
      now: () => clock,
      budgetMs: 50,
      openBuilderRuns: async () => [],
      slots: vi.fn(),
      decidedBetween: async () => false,
      askedSince: async () => asked,
    };
    const board = await sweep(deps, {});
    const read = { 'read-by-passes': board.lines };
    clock = at;
    const quiet = await sweep(deps, read, board.digest);
    expect(quiet.quiet.noAction).toBe(6);
    expect(quiet.verdict).toMatchObject({ act: 'keep', nudge: false });
    expect(quiet.quiet.interval?.leftSeconds).toBeGreaterThan(0);

    // the receiver places the owner's line on galewshot and core wakes its master (`roomAsk.asked`)
    owed = { roomAsks: [ownerLine] };
    asked = true;
    clock = at + 45_000;
    const woken = await sweep(deps, read, board.digest);
    expect(woken.lines).toContain('room-ask:row-1527');
    expect(woken.quiet.personWaits).toBe(true);
    expect(woken.verdict).toMatchObject({ nudge: true });
  });

  it('once a composition began after the line, later sweeps answer from it and compose nothing more', async () => {
    let clock = at;
    let asked = false;
    const compose = vi.fn(async () => composedOf({ roomAsks: [ownerLine] }));
    const deps: OwedCacheDeps = {
      compose,
      now: () => clock,
      budgetMs: 50,
      openBuilderRuns: async () => [],
      slots: vi.fn(),
      decidedBetween: async () => false,
      askedSince: async (_p, since) => asked && since.getTime() < at + 1_000,
    };
    await readMasterWorkForVerdict('box', 'galewshot', null, false, deps);
    asked = true;
    clock = at + 2_000;
    await readMasterWorkForVerdict('box', 'galewshot', null, false, deps);
    expect(compose).toHaveBeenCalledTimes(2);
    clock = at + 10_000;
    await readMasterWorkForVerdict('box', 'galewshot', null, false, deps);
    await readMasterWorkForVerdict('box', 'galewshot', null, false, deps);
    expect(compose).toHaveBeenCalledTimes(2);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ before: [] as string[] }));
vi.mock('./work-lines-seen.js', () => ({ workLinesAt: async () => seen.before }));
vi.mock('./carried.js', () => ({ withHandover: async (work: unknown) => work }));

import type { MasterFacts } from '@forge/contracts/master-verdict';
import { releaseHoldsLapsed } from './hold-watch.js';
import type { Owed } from './owed.js';
import { judgedWorkOf, workOf } from './owed-compose.js';
import type { EventWatched, HeldEvents, ReleaseActHeld } from './ports.js';
import { judged, masterVerdict } from './verdict.js';
import { workLines } from './work-lines.js';

// @direct-test-of packages/core/src/masters/owed-compose.ts
// @direct-test-of packages/core/src/release-batch/master-owed-acts.ts

const owedNone = {
  ...{ designs: [], designApprovals: [], revisions: [], breakdowns: [], triages: [] },
  ...{ confirms: [], comments: [], documents: [], builderRuns: [], releaseNotes: [] },
  ...{ warnedNotes: [], unnamedReleases: [], releaseMerges: [], releaseApprovals: [] },
  ...{ releaseActs: [], standingActs: [], answers: [], stewardAsks: [], questions: [] },
  ...{ landedWork: [], wedgedWork: [], marks: [], filings: [], recordings: [] },
  ...{ releaseHolds: [], endedRunHolds: [], requests: [], carriers: [], intakeFailures: [] },
  ...{ reviews: [], liveChecks: [], contentLanguage: 'en' },
} as unknown as Owed;

const heldPromotion: ReleaseActHeld = {
  version: '1.4.0',
  key: 'standing.act.openPromotion',
  act: 'open the promotion change request',
  condition: 'release 1.4.0 waits until merge request !351 merged (only the owner may merge)',
};
const mr = (state: string, open: boolean, unread?: string): EventWatched => ({
  what: 'merge 351',
  said: 'merge request !351',
  state,
  open,
  ...(unread ? { unread } : {}),
});

function portsReading(event: EventWatched, asked: HeldEvents[] = []) {
  return {
    releaseActsHeld: async () => [heldPromotion],
    releasesNamed: async () => [],
    eventsNamed: async (_p: string, named: HeldEvents) => {
      asked.push(named);
      return [event];
    },
  };
}

async function sweep(event: EventWatched, pane: 'alive' | 'absent') {
  const releaseActs = await releaseHoldsLapsed(portsReading(event), 'p');
  const read = await workOf(
    {
      admissibleNow: [],
      owedNow: { ...owedNone, releaseActs },
      mode: 'direct',
      slots: { held: 2, inUse: 0 },
      waits: [],
    },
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

describe('FB-1661: a release or draft release held on a merge lapses on that merge by itself', () => {
  beforeEach(() => {
    seen.before = workLines([], owedNone, false);
  });

  it('reads the merge the condition names, never the held release as a version to wait on', async () => {
    const asked: HeldEvents[] = [];
    const own = async () => [{ version: '1.4.0', state: 'landed', open: false }];
    const ports = { ...portsReading(mr('open', true), asked), releasesNamed: own };
    expect(await releaseHoldsLapsed(ports, 'p')).toEqual([]);
    expect(asked[0]?.merge).toEqual(['351']);
  });

  it('while the request is open the held release places no master and sends no nudge', async () => {
    const absent = await sweep(mr('open, read 01:00Z', true), 'absent');
    expect(absent.verdict).toMatchObject({ act: 'withhold', reason: 'nothing_owed' });
    const alive = await sweep(mr('open, read 01:00Z', true), 'alive');
    expect(alive.verdict).toMatchObject({ act: 'keep', nudge: false });
    expect(alive.read.work.owed).toBe(0);
  });

  it('the merge lapses the hold and places exactly one master, its act said with what happened', async () => {
    const placed = await sweep(mr('merged, read 02:00Z', false), 'absent');
    expect(placed.verdict).toMatchObject({ act: 'place' });
    expect(placed.read.work.owed).toBe(1);
    expect(placed.read.work.owedLine).toContain(
      'your hold on it lapsed, merge request !351 (merged, read 02:00Z)',
    );
    expect(placed.read.work.owedLine).toContain('"decision":"lift"');
    seen.before = placed.read.lines as string[];
    const again = await sweep(mr('merged, read 02:00Z', false), 'alive');
    expect(again.verdict).toMatchObject({ act: 'keep', nudge: false });
  });

  it('a repository Forge cannot read is said with why, so the master knows no wake comes', async () => {
    const { read } = await sweep(mr('open', true, 'no active source host binding'), 'alive');
    expect(read.work.owedLine).toContain(
      'Forge cannot read what your hold on it waits on, merge request !351 (no active source host binding)',
    );
  });
});

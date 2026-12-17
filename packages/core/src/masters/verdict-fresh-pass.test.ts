import { saidDisagreements } from '@forge/contracts/said';
import { describe, expect, it } from 'vitest';
import { type MasterJudged, masterVerdict as masterVerdict_ } from './verdict.js';

/** Every verdict's English is the sentence it says (`saidDisagreements`). */
const masterVerdict = ((...a: Parameters<typeof masterVerdict_>) => {
  const v = masterVerdict_(...a);
  expect(saidDisagreements(v)).toEqual([]);
  return v;
}) as typeof masterVerdict_;

// REQ-122 BC-3, BC-5: a pass is a fresh session, closed when its pass ends, on the tier its work needs.
const noWork = { admissible: 0, owed: 0, liveChecks: 0, waits: [], poolWaits: false, jobPanes: 0 };
const online = { runnerStatus: 'online', exclusive: false, passOpen: false, archivedAt: null };

function facts(over: Partial<MasterJudged> = {}): MasterJudged {
  return {
    restarting: null,
    terminal: true,
    standing: 'proceed',
    pane: 'alive',
    capability: 'current',
    serversReadable: true,
    work: { ...noWork, owed: 1 },
    conversation: { id: 'conv-1', transcript: 'present', elsewhere: 'none' },
    placement: null,
    holding: { kind: 'nothing' },
    turn: { kind: 'ended' },
    idle: {
      noWorkForSeconds: null,
      pane: { doing: 'idle', lastEvent: 'stop', lastEventAgoSeconds: 0 },
      children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
    },
    limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
    nudge: { digest: 'd2', last: { digest: 'd1', agoSeconds: 0 }, since: 'ran' },
    ...over,
  };
}

describe('pass_ended: a pass is a fresh session', () => {
  it('replaces a pane whose last pass ended and nothing runs, rather than nudging it again', () => {
    const v = masterVerdict(facts(), online);
    expect(v).toMatchObject({ act: 'replace', reason: 'pass_ended', resume: null, nudge: true });
  });

  it('keeps and nudges it while the pass is open, a turn runs, or a run it holds still works', () => {
    expect(masterVerdict(facts(), { ...online, passOpen: true }).act).toBe('keep');
    expect(masterVerdict(facts({ turn: { kind: 'in_turn', what: 'busy' } }), online).act).toBe(
      'keep',
    );
    const working = { kind: 'resumed' as const, silentMs: 0 };
    expect(
      masterVerdict(
        facts({ holding: { kind: 'these', runs: [{ name: 'r1', subagent: working }] } }),
        online,
      ).act,
    ).toBe('keep');
  });

  it('does not replace a pane that has not yet run a pass', () => {
    const fresh = facts({
      nudge: { digest: 'd2', last: { digest: 'd1', agoSeconds: 0 }, since: 'unreported' },
    });
    expect(masterVerdict(fresh, online).act).toBe('keep');
  });

  it('places on the tier its work reads as, and on large where none is named', () => {
    const absent = facts({ pane: 'absent', capability: null });
    expect(masterVerdict(absent, { ...online, model: 'small' })).toMatchObject({
      act: 'place',
      resume: null,
      model: 'small',
    });
    expect(masterVerdict(absent, online)).toMatchObject({ act: 'place', model: 'large' });
  });
});

describe('a pane keeps the tier it was placed on (REQ-122 BC-5)', () => {
  // the box reported no turn read as ended: only the tier mismatch can replace this pane
  const unread = facts({
    turn: { kind: 'in_turn', what: 'busy' },
    nudge: { digest: 'd2', last: { digest: 'd1', agoSeconds: 0 }, since: 'unreported' },
  });
  const quiet = { ...online, model: 'large' as const };

  it('replaces a small pane handed work that needs the large tier, and the reverse', () => {
    expect(masterVerdict(unread, { ...quiet, paneModel: 'small' })).toMatchObject({
      act: 'replace',
      reason: 'pass_ended',
      resume: null,
      model: 'large',
    });
    expect(masterVerdict(unread, { ...online, model: 'small', paneModel: 'large' })).toMatchObject({
      act: 'replace',
      model: 'small',
    });
  });

  it('keeps a pane on the tier its work needs, one with no recorded tier, and one mid-pass', () => {
    expect(masterVerdict(unread, { ...quiet, paneModel: 'large' }).act).toBe('keep');
    expect(masterVerdict(unread, { ...quiet, paneModel: null }).act).toBe('keep');
    expect(masterVerdict(unread, { ...quiet, paneModel: 'small', passOpen: true }).act).toBe(
      'keep',
    );
  });
});

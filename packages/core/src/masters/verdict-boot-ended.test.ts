import { masterFactsSchema } from '@forge/contracts/master-verdict';
import { saidDisagreements } from '@forge/contracts/said';
import { describe, expect, it } from 'vitest';
import { type MasterJudged, masterVerdict as masterVerdict_ } from './verdict.js';

const masterVerdict = ((...a: Parameters<typeof masterVerdict_>) => {
  const v = masterVerdict_(...a);
  expect(saidDisagreements(v)).toEqual([]);
  return v;
}) as typeof masterVerdict_;

const online = { runnerStatus: 'online', exclusive: false, passOpen: false, archivedAt: null };

function draining(runs: Array<{ name: string; bootEnded?: boolean }>): MasterJudged {
  return {
    restarting: null,
    terminal: true,
    standing: 'proceed',
    pane: 'alive',
    capability: 'current',
    serversReadable: true,
    work: { admissible: 0, owed: 1, liveChecks: 0, waits: [], poolWaits: false, jobPanes: 0 },
    conversation: { id: 'conv-1', transcript: 'present', elsewhere: 'none' },
    placement: {
      placed: { skill: 'aaaaaaaaaaaa' },
      unreadable: null,
      now: { skill: 'ffffffffffff' },
    },
    holding: {
      kind: 'these',
      runs: runs.map((r) => ({ ...r, subagent: { kind: 'no_turn_end' as const, silentMs: 0 } })),
    },
    turn: { kind: 'ended' },
    idle: {
      noWorkForSeconds: 0,
      pane: { doing: 'idle', lastEvent: 'stop', lastEventAgoSeconds: 0 },
      children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
    },
    limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
    nudge: { digest: 'd1', last: null, since: 'unreported', added: null },
  };
}

const HELD = 'open run(s) whose subagent may still be working';

// FB-1710, sid-xeon-1 2026-12-28: four runs of the boot before a reboot held a drained pane's successor.
describe('a run declared under a boot the box has rebooted out of holds no drain (ISS-2284)', () => {
  it('the box may say a held run is boot-ended, or say nothing as an older box does', () => {
    const holding = masterFactsSchema.shape.holding;
    const subagent = { kind: 'no_turn_end', silentMs: 0 };
    for (const run of [{ bootEnded: true }, { bootEnded: false }, {}]) {
      const runs = [{ name: 'r1', subagent, ...run }];
      expect(holding.safeParse({ kind: 'these', runs }).success).toBe(true);
    }
  });

  it('a pane whose only open runs are boot-ended is replaced, its successor inheriting them', () => {
    const v = masterVerdict(
      draining([
        { name: '88ccda2c (ISS-1)', bootEnded: true },
        { name: '5620f47e', bootEnded: true },
      ]),
      online,
    );
    expect(v).toMatchObject({ act: 'replace', reason: 'outdated', nudge: true });
    expect(v.because).not.toContain(HELD);
    expect(v.because).toContain('88ccda2c (ISS-1) — declared under a boot this box has since');
  });

  it('a run on the current boot still holds the drain, alone or beside a boot-ended one', () => {
    for (const runs of [
      [{ name: 'e985007b (ISS-2)' }],
      [{ name: 'e985007b (ISS-2)', bootEnded: false }],
      [{ name: '88ccda2c', bootEnded: true }, { name: 'e985007b (ISS-2)' }],
    ]) {
      const v = masterVerdict(draining(runs), online);
      expect(v).toMatchObject({ act: 'keep', drain: true });
      expect(v.because).toContain(`it holds 1 ${HELD}: e985007b (ISS-2)`);
      expect(v.because).not.toContain('88ccda2c');
    }
  });
});

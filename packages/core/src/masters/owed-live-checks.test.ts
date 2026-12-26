import type { ReleaseContentIssue, ReleaseSummary } from '@forge/contracts/releases';
import { saidDisagreements } from '@forge/contracts/said';
import { describe, expect, it } from 'vitest';
import { liveChecksLine, liveChecksOf, liveChecksReach } from './owed-live-checks.js';
import { type MasterJudged, masterVerdict } from './verdict.js';

// ISS-1200: the live verdicts the latest shipped release owes are master work, bounded to the issues
// it closed that nothing judged on production; where no pane can declare their judge, the verdict
// says they wait. The route through the app is `tests/integration/master-owed-live-check-e2e.test.ts`.

const issue = (over: Partial<ReleaseContentIssue>): ReleaseContentIssue => ({
  id: 'i-1',
  key: 'ISS-1',
  title: 'issue',
  status: 'closed',
  proof: 'open',
  changeRequest: null,
  unreached: null,
  ...over,
});

const release = (state: ReleaseSummary['state'], issues: ReleaseContentIssue[]) =>
  ({
    version: '1.48.0',
    state,
    contents: [{ requirement: null, issues }],
  }) as unknown as ReleaseSummary;

describe('the live verdicts a shipped release owes', () => {
  it('counts only the closed issues a shipped release reads open', () => {
    const owed = liveChecksOf(
      release('shipped', [
        issue({}),
        issue({ id: 'i-2', key: 'ISS-2', proof: 'proven' }),
        issue({ id: 'i-3', key: 'ISS-3', proof: 'failing' }),
        issue({ id: 'i-4', key: 'ISS-4', proof: 'unrecorded' }),
        // reopened after the release: back in work, not waiting on this release's judge
        issue({ id: 'i-5', key: 'ISS-5', status: 'open' }),
      ]),
    );
    expect(owed).toEqual([{ version: '1.48.0', issueId: 'i-1', key: 'ISS-1' }]);
  });

  it('owes nothing where no release shipped to production', () => {
    expect(liveChecksOf(null)).toEqual([]);
    expect(liveChecksOf(release('landed', [issue({})]))).toEqual([]);
  });

  it('names each issue and the release, and says nothing where none is owed', () => {
    expect(liveChecksLine([])).toBe('');
    const line = liveChecksLine(liveChecksOf(release('shipped', [issue({})])));
    expect(line).toContain(
      '1 issue the shipped release 1.48.0 carried owes its live verdict (ISS-1 i-1)',
    );
    expect(line).toContain('`--role qa`');
    // ISS-1682 c1: one judging run per release, its whole roster in one call
    expect(line).toContain('A release is judged once for its whole roster');
    expect(line).toContain('`POST /api/projects/:id/releases/1.48.0/roster-judgement`');
    expect(line).toContain('never issue by issue');
    // ISS-1355: the door that moves a criterion out without unearning it, named in the nudge
    expect(line).toContain(
      'out on the record without unearning it, through the verdict door (`POST /api/issues/:id/verdicts`)',
    );
    expect(line).toContain('which never displaces a pass there');
  });
});

// ISS-1218: ISS-1216's three criteria were recorded skipped at dev.655's build for want of a route
// (the owner's own page), and the nudge asked for a judging run on every pass after: its one way out,
// a person's question, is refused on a closed issue.
describe('a closed issue skipped for want of a route waits on what is missing (ISS-1218)', () => {
  const missing = ['a credential that can read the owner’s /me/attention'];
  const shipped = release('shipped', [
    issue({ unreached: missing }),
    issue({ id: 'i-2', key: 'ISS-2' }),
  ]);

  it('owes no judging run on it, and says what each skip names missing', () => {
    const reach = liveChecksReach(liveChecksOf(shipped), { name: 'dev', testing: 'qa' }, new Set());
    expect(reach.liveChecks.map((c) => c.key)).toEqual(['ISS-2']);
    expect(reach.liveChecksWaiting).toEqual([
      expect.objectContaining({ key: 'ISS-1', waits: { kind: 'skipped', missing } }),
    ]);
    const line = liveChecksLine(reach.liveChecks, reach.liveChecksWaiting);
    expect(line).toContain('ISS-1 i-1 on 1.48.0: every criterion still open is recorded skipped');
    expect(line).toContain(missing[0]);
    expect(line).toContain(
      '1 issue the shipped release 1.48.0 carried owes its live verdict (ISS-2 i-2)',
    );
  });

  it('still owes an issue with any criterion carrying no verdict at the build', () => {
    expect(liveChecksOf(release('shipped', [issue({ unreached: null })]))).toEqual([
      { version: '1.48.0', issueId: 'i-1', key: 'ISS-1' },
    ]);
  });
});

describe('a live check counts only where a judge can get in (FB-611)', () => {
  const checks = [
    { version: '0.21.0', issueId: 'i-1', key: 'ISS-1' },
    { version: '0.21.0', issueId: 'i-2', key: 'ISS-2' },
  ];

  it('counts each where the environment judged on names a testing profile and nobody owes a question', () => {
    const reach = liveChecksReach(checks, { name: 'staging', testing: 'qa' }, new Set(['i-2']));
    expect(reach.liveChecks.map((c) => c.key)).toEqual(['ISS-1']);
    expect(reach.liveChecksWaiting).toEqual([{ ...checks[1], waits: { kind: 'question' } }]);
  });

  it('counts none where that environment names no profile, or none is named, and says why', () => {
    for (const judging of [{ name: 'staging', testing: null }, null]) {
      const reach = liveChecksReach(checks, judging, new Set());
      expect(reach.liveChecks).toEqual([]);
      expect(reach.liveChecksWaiting).toHaveLength(2);
      const line = liveChecksLine(reach.liveChecks, reach.liveChecksWaiting);
      expect(line).toContain('2 live verdicts a shipped release owes wait on a person, not on you');
      expect(line).toContain(
        judging
          ? '`staging` names no testing profile'
          : 'the project names no environment to judge on',
      );
      expect(line).not.toContain('--role qa');
    }
  });
});

function judged(liveChecks: number, over: Partial<MasterJudged> = {}): MasterJudged {
  return {
    restarting: null,
    terminal: true,
    standing: 'proceed',
    pane: 'alive',
    capability: 'current',
    serversReadable: true,
    work: {
      admissible: 0,
      owed: liveChecks,
      liveChecks,
      waits: [],
      poolWaits: false,
      jobPanes: 0,
    },
    conversation: { id: 'conv-1', transcript: 'present', elsewhere: 'none' },
    placement: { placed: { plugins: 'a' }, unreadable: null, now: { plugins: 'b' } },
    holding: { kind: 'nothing' },
    turn: { kind: 'ended' },
    idle: {
      noWorkForSeconds: null,
      pane: { doing: 'idle', lastEvent: 'stop', lastEventAgoSeconds: 0 },
      children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
    },
    limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
    nudge: { digest: 'd1', last: null, since: 'unreported' },
    ...over,
  };
}

const online = { runnerStatus: 'online', exclusive: false, passOpen: false, archivedAt: null };
const WAITS = 'live verdict(s) wait on a pane';

describe('a verdict that leaves no pane to declare the judge names the wait', () => {
  it('a pane kept draining by a working run says the live verdicts wait', () => {
    const v = masterVerdict(
      judged(2, {
        holding: {
          kind: 'these',
          runs: [{ name: 'run-a', subagent: { kind: 'resumed', silentMs: 0 } }],
        },
      }),
      online,
    );
    expect(v).toMatchObject({ act: 'keep', drain: true });
    expect(v.because).toContain(`2 ${WAITS}`);
    expect(saidDisagreements(v)).toEqual([]);
  });

  it('a withheld placement says them too; a pane that can judge them is not told they wait', () => {
    const withheld = masterVerdict(judged(1, { pane: 'absent' }), {
      ...online,
      runnerStatus: 'draining',
    });
    expect(withheld).toMatchObject({ act: 'withhold', reason: 'runner_not_accepting' });
    expect(withheld.because).toContain(`1 ${WAITS}`);
    const replaced = masterVerdict(judged(1), online);
    expect(replaced).toMatchObject({ act: 'replace', reason: 'outdated' });
    expect(replaced.because).not.toContain(WAITS);
    const drained = masterVerdict(judged(0), online);
    expect(drained).toMatchObject({ act: 'keep', drain: true });
    expect(drained.because).not.toContain(WAITS);
  });
});

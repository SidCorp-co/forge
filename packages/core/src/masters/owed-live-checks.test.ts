import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReleaseContentIssue, ReleaseSummary } from '@forge/contracts/releases';
import { saidDisagreements } from '@forge/contracts/said';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { QA_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { CONTRACTS_DIR } from '../api-contract/routes.js';
import type { RosterJudgementCode } from '../release-batch/roster-judgement.js';
import { liveChecksLine, liveChecksOf, liveChecksReach } from './owed-live-checks.js';
import { type MasterJudged, masterVerdict } from './verdict.js';

// @direct-test-of packages/core/drizzle/migrations/0821_the_judging_guide_teaches_one_roster_call_per_shipped_release.sql
// @direct-test-of packages/core/drizzle/migrations/0850_a_batch_judge_is_declared_once_over_every_issue_it_judges.sql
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

const shippedOf = (r: ReleaseSummary, judgedAt: string | null = null) => [{ release: r, judgedAt }];

describe('each release cut is judged once for its roster (ISS-1682 c1)', () => {
  const cut = (version: string, ids: string[]) =>
    ({
      ...release(
        'shipped',
        ids.map((id) => issue({ id: `i-${id}`, key: `ISS-${id}` })),
      ),
      version,
    }) as ReleaseSummary;

  it('still asks the roster call of a release a newer ship overtook before it was judged', () => {
    const owed = liveChecksOf([
      { release: cut('1.49.0', ['2']), judgedAt: null },
      { release: cut('1.48.0', ['1', '2']), judgedAt: null },
    ]);
    expect(owed.map((c) => `${c.key}@${c.version}`)).toEqual(['ISS-2@1.49.0', 'ISS-1@1.48.0']);
    const line = liveChecksLine(owed);
    expect(line).toContain('the shipped release 1.49.0, 1.48.0 carried');
    expect(line).toContain('`POST /api/projects/:id/releases/:version/roster-judgement`');
  });

  it('never asks the roster call of a release already judged once: the door refuses a second', () => {
    const line = liveChecksLine(
      liveChecksOf(shippedOf(cut('1.48.0', ['1']), '2026-12-27T00:00:00.000Z')),
    );
    expect(line).toContain('release 1.48.0, already judged once for its whole roster');
    expect(line).toContain('`POST /api/issues/:id/verdicts`');
    expect(line).not.toContain('roster-judgement');
  });
});

describe('the owed line names the commit each release counts verdicts on', () => {
  it('names the build in the roster call and in the per-issue ask', () => {
    const builds = new Map([['i-1', '6cf687c4'.padEnd(40, '0')]]);
    for (const judgedAt of [null, '2026-12-27T00:00:00.000Z']) {
      const line = liveChecksLine(
        liveChecksOf([{ release: release('shipped', [issue({})]), judgedAt, builds }]),
      );
      expect(line).toContain(`1.48.0 counts \`${'6cf687c4'.padEnd(40, '0')}\``);
    }
  });
});

describe('the live verdicts a shipped release owes', () => {
  it('counts only the closed issues a shipped release reads open', () => {
    const owed = liveChecksOf(
      shippedOf(
        release('shipped', [
          issue({}),
          issue({ id: 'i-2', key: 'ISS-2', proof: 'proven' }),
          issue({ id: 'i-3', key: 'ISS-3', proof: 'failing' }),
          issue({ id: 'i-4', key: 'ISS-4', proof: 'unrecorded' }),
          // reopened after the release: back in work, not waiting on this release's judge
          issue({ id: 'i-5', key: 'ISS-5', status: 'open' }),
        ]),
      ),
    );
    expect(owed).toEqual([{ version: '1.48.0', issueId: 'i-1', key: 'ISS-1' }]);
  });

  it('owes nothing where no release shipped to production', () => {
    expect(liveChecksOf([])).toEqual([]);
    expect(liveChecksOf(shippedOf(release('landed', [issue({})])))).toEqual([]);
  });

  it('names each issue and the release, and says nothing where none is owed', () => {
    expect(liveChecksLine([])).toBe('');
    const line = liveChecksLine(liveChecksOf(shippedOf(release('shipped', [issue({})]))));
    expect(line).toContain(
      '1 issue the shipped release 1.48.0 carried owes its live verdict (ISS-1 i-1)',
    );
    expect(line).toContain('`forge-runner run declare --issue <key>,<key> --role qa`');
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

describe('the judging guide the line points at teaches the one roster call (ISS-1682)', () => {
  const flat = QA_GUIDE.body.split(/\s+/).join(' ');
  const ROSTER = '/api/projects/{projectId}/releases/{version}/roster-judgement';
  const contract = JSON.parse(
    readFileSync(resolve(CONTRACTS_DIR, 'forge-api.openapi.json'), 'utf8'),
  ) as {
    paths: Record<
      string,
      { post?: { requestBody?: { content: Record<string, { schema: object }> } } }
    >;
    components?: object;
  };
  const accepts = (body: unknown) => {
    const content = contract.paths[ROSTER]?.post?.requestBody?.content ?? {};
    const schema = Object.values(content)[0]?.schema;
    if (!schema) throw new Error(`the contract serves no body for POST ${ROSTER}`);
    const ajv = new Ajv2020({ strict: false, validateFormats: false });
    return ajv.validate({ ...schema, components: contract.components }, body);
  };
  const workedCall = () => {
    const at = QA_GUIDE.body.indexOf('/roster-judgement`');
    const block =
      at < 0 ? undefined : QA_GUIDE.body.slice(at).match(/```json\n([\s\S]*?)\n```/)?.[1];
    if (!block) throw new Error('the judging guide shows no worked roster call');
    return JSON.parse(block) as { commit: string; verdicts: { verdict: string }[] };
  };

  it('names the roster door, the read its commit and roster come from, once per release', () => {
    expect(flat).toContain('`POST /api/projects/:id/releases/:version/roster-judgement`');
    expect(flat).toContain('`{ commit, run, verdicts: [{ issue, criterion, verdict, reason }] }`');
    expect(flat).toContain('`GET /api/projects/:id/releases/:version` answers `release.head`');
    expect(flat).toContain('records them all in one call, never issue by issue');
  });

  it('shows a worked call the door accepts as written, a skip naming what is missing inside it', () => {
    const call = workedCall();
    expect(accepts(call)).toBe(true);
    expect(call.verdicts.map((v) => v.verdict)).toContain('skipped');
    expect(accepts({ ...call, release: '0.4.0-dev.1158' })).toBe(false);
    expect(
      accepts({
        commit: call.commit,
        verdicts: [{ issue: 'ISS-12', criterion: '1', verdict: 'met' }],
      }),
    ).toBe(false);
  });

  it('sends what the call cannot carry to the verdict door, and a refused verdict resends the call whole', () => {
    expect(flat).toContain(
      'A criterion that cannot be judged on that build goes in the same call as `skipped`, naming what is missing',
    );
    expect(flat).toContain('a skip there is refused `VERDICT_SKIP_OVER_PASS`');
    expect(flat).toContain(
      "a criterion the issue's design classes `observable` or `server_side`, and one the owner's `decision` accepts as proven by a test (`acceptedOn`), is written through the verdict door (`POST /api/issues/:id/verdicts`)",
    );
    expect(flat).toContain(
      'One refused verdict writes none of them: fix it and send the call again whole.',
    );
  });

  it('names only refusals the roster door returns', () => {
    const taught: RosterJudgementCode[] = [
      'ROSTER_ALREADY_JUDGED',
      'ROSTER_NOT_RECORDED',
      'ROSTER_NOT_RELEASE_HEAD',
    ];
    const named = new Set(flat.match(/\bROSTER_[A-Z_]+\b/g));
    expect([...named].sort()).toEqual([...taught].sort());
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
    const reach = liveChecksReach(
      liveChecksOf(shippedOf(shipped)),
      { name: 'dev', testing: 'qa' },
      new Set(),
    );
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
    expect(liveChecksOf(shippedOf(release('shipped', [issue({ unreached: null })])))).toEqual([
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

  it('counts each as the master’s where the environment keeps its test login on a box, naming the box (ISS-2284 c94)', () => {
    const login = { name: 'owner', role: 'org-owner', box: 'sid-xeon-1', path: '~/s/owner.json' };
    const reach = liveChecksReach(
      checks,
      { name: 'prod', testing: null, boxLogins: [login] },
      new Set(),
    );
    expect(reach.liveChecksWaiting).toEqual([]);
    const line = liveChecksLine(reach.liveChecks, reach.liveChecksWaiting);
    expect(line).toContain('--role qa');
    expect(line).toContain('`owner` (org-owner) in ~/s/owner.json on box sid-xeon-1');
    expect(line).toContain('from another box, ask the master on sid-xeon-1');
    expect(line).not.toContain('wait on a person');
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
          ? '`staging` names no testing profile and Forge knows of no test login for it'
          : 'the project names no environment to judge on',
      );
      if (judging) expect(line.indexOf('`boxLogins`')).toBeLessThan(line.indexOf('until a person'));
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

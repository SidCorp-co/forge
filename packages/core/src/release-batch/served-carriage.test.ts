// @direct-test-of packages/core/src/release-batch/served-carriage.ts
// @direct-test-of packages/core/src/release-batch/criterion-reading.ts
// @direct-test-of packages/core/src/release-batch/served-over.ts
// ISS-1290: forge-dev served 0.4.0-dev.717 (4198c1a6), which descends from 0.4.0-dev.716's head
// (eff4f0b5), when ISS-1272 c1 was judged there; dev.717's commits touch none of the issue's files, and
// dev.716 still read 0 of 33 proven: a commit pass counted only at the release's own build. Its issues
// were placed on it by shipped-in records after the cut, so its roster names them as these fixtures do.

import { describe, expect, it } from 'vitest';
import { type Carriage, carriageKey } from '../issues/index.js';
import { type CriterionReading, criterionReadingsAt, headsOf } from './criterion-reading.js';
import type { CarriedVerdict, IssueFact } from './release-facts.js';
import {
  type OpenReleaseRun,
  openReleaseOf,
  type ServedCarriageDeps,
  servedCarriagesOf,
} from './served-carriage.js';
import type { KeptRange } from './shipped-range.js';
import type { ShippedReleaseRun } from './shipped-releases.js';

const HEAD = 'eff4f0b5e47ad307061b79258a484667b9fdcedd';
const LIVE = '4198c1a695d5421815d2aa2281580d3c6ebbe39d';
const BASE = '565075a0fcdee6efd1df7975d376f58269f5f746';
const ISSUE_ID = '135d4eeb-b2b1-405c-bf73-b1e763bb365c';
const FILE = 'packages/core/src/masters/owed-standings.ts';
const MARKED = 'packages/core/src/guides/master-guide.test.ts';

const release = (version: string, commit: string, issueIds: string[]): ShippedReleaseRun => ({
  runId: `run-${version}`,
  version,
  commit,
  issueIds,
  cutAt: new Date('2026-11-17T17:32:06Z'),
});
const DEV_716 = release('0.4.0-dev.716', HEAD, [ISSUE_ID]);
const DEV_717 = release('0.4.0-dev.717', LIVE, ['other-issue']);

const changedIn = (paths: string[], base: string, head: string): KeptRange => ({
  base,
  head,
  changed: paths.map((path) => ({ path, change: 'changed' as const })),
});
// as a runner at ISS-1259 or later reports it: each commit with its subject and files
const REPORTED_716: KeptRange = {
  ...changedIn([FILE, MARKED, 'CHANGELOG.md'], BASE, HEAD),
  commits: [
    {
      sha: 'a'.repeat(40),
      subject: 'fix(masters): a triage it may accept (ISS-1273)',
      paths: [FILE],
    },
    { sha: 'b'.repeat(40), subject: 'test(guides): another issue (ISS-1279)', paths: [MARKED] },
  ],
};
// as dev.716's was kept on forge-dev: by a runner older than ISS-1259, with no commits
const OLD_716 = changedIn([FILE, MARKED, 'CHANGELOG.md'], BASE, HEAD);

let seq = 0;
function pass(commitSha: string): CarriedVerdict {
  seq += 1;
  const at = new Date(Date.UTC(2026, 10, 17, 18, seq)).toISOString();
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    criterionId: 'c1',
    verdict: 'pass',
    identityKind: 'commit',
    commitSha,
    runtimeRef: null,
    releaseVersion: null,
    acceptedOn: null,
    at,
    reason: 'held live',
    evidence: [],
    agency: 'agent',
    byBuilder: false,
    authored: true,
    recordedAt: at,
  };
}

function issueJudgedAt(commit: string): IssueFact {
  return {
    id: ISSUE_ID,
    key: 'ISS-1273',
    title: 'ISS-1273',
    status: 'closed',
    updatedAt: new Date(0),
    releaseNotes: null,
    requirementId: null,
    criteria: [
      {
        n: 1,
        statement: 'criterion 1',
        standing: 'pass',
        bc: null,
        identity: null,
        reason: null,
        judgedAt: null,
        judgedBy: null,
        proven: false,
        unverified: null,
      },
    ],
    afterRelease: new Set<number>(),
    classes: new Map(),
    verdicts: new Map([[1, [pass(commit)]]]),
    voided: new Map(),
    reopenedAt: null,
    closedAt: [],
    // a batch mark: it names a commit of another issue, so its paths alone are not the issue's files
    merged: {
      at: new Date('2026-11-17T17:08:22Z'),
      landing: null,
      artifacts: null,
      commitSha: null,
      readPaths: {
        read: 'box',
        commit: 'b'.repeat(40),
        changes: [{ path: MARKED, change: 'changed' }],
      },
    },
  };
}

function deps(ranges: Record<string, KeptRange>): ServedCarriageDeps {
  return {
    releases: async () => [DEV_716, DEV_717],
    heldAncestry: async () => new Map(),
    ranges: async (ids) =>
      new Map(ids.flatMap((id) => (ranges[id] ? [[id, ranges[id]] as const] : []))),
  };
}

/** Criterion 1 as release dev.716 reads it, the issue judged at `commit`, over `ranges`. */
async function onDev716(
  commit: string,
  ranges: Record<string, KeptRange>,
  judgedOn: string | null = null,
): Promise<CriterionReading> {
  const issue = issueJudgedAt(commit);
  const served = await servedCarriagesOf(
    'forge',
    new Map([[issue.id, issue]]),
    judgedOn,
    deps(ranges),
  );
  const [reading] = criterionReadingsAt(
    issue,
    HEAD,
    { judge: 'independent', judgedOn, served },
    DEV_716.version,
  );
  return reading as CriterionReading;
}

describe('a pass judged at a later served build, on the release it carries (ISS-1290)', () => {
  it('counts on the release where the later build descends from its head and its commits touch none of the issue files', async () => {
    const read = await onDev716(LIVE, {
      [DEV_716.runId]: REPORTED_716,
      [DEV_717.runId]: changedIn(['packages/core/src/lessons/pass.ts'], HEAD, LIVE),
    });
    expect(
      read.view.proven,
      'ISS-1290: a pass at a later served build that carries the release unchanged counts on that release',
    ).toBe(true);
    expect(read.view).toMatchObject({ standing: 'pass', unverified: null });
    expect(read.onBuild?.commitSha).toBe(LIVE);
  });

  it('does not count where a commit between touches one of the issue files, and names the file', async () => {
    const read = await onDev716(LIVE, {
      [DEV_716.runId]: REPORTED_716,
      [DEV_717.runId]: changedIn([FILE], HEAD, LIVE),
    });
    expect(read.view).toMatchObject({ proven: false, standing: 'unjudged' });
    expect(read.view.unverified).toContain(`\`${FILE}\``);
  });

  it('names what is missing where the release range kept no commits, never a silent unjudged', async () => {
    const read = await onDev716(LIVE, {
      [DEV_716.runId]: OLD_716,
      [DEV_717.runId]: changedIn(['packages/core/src/lessons/pass.ts'], HEAD, LIVE),
    });
    expect(read.view.proven).toBe(false);
    expect(read.view.unverified).toContain('kept no commits');
    expect(read.view.unverified).toContain(
      `\`forge-runner release range --project-id forge\` with \`--run ${DEV_716.runId} --head ${HEAD}\` (0.4.0-dev.716)`,
    );
  });

  it('names a later build no release Forge verified, and never counts a pass at an earlier one', async () => {
    const unrecorded = await onDev716('c'.repeat(40), { [DEV_716.runId]: REPORTED_716 });
    expect(unrecorded.view.proven).toBe(false);
    expect(unrecorded.view.unverified).toContain('is no release Forge verified');
    const earlier = await onDev716(BASE, {});
    expect(earlier.view.proven).toBe(false);
    expect(earlier.view.unverified).not.toContain('does not descend');
  });

  it('weighs nothing where the project proves releases on a testing environment', async () => {
    const read = await onDev716(
      LIVE,
      {
        [DEV_716.runId]: REPORTED_716,
        [DEV_717.runId]: changedIn(['x.ts'], HEAD, LIVE),
      },
      'staging',
    );
    expect(read.view.proven).toBe(false);
  });
});

describe('a pass judged at an earlier release, on the later release that descends from it (ISS-2379 c6)', () => {
  const EARLY = BASE;
  const DEV_715 = release('0.4.0-dev.715', EARLY, [ISSUE_ID]);
  async function onDev716From715(
    covers: string[] | null,
    range716: KeptRange | null,
  ): Promise<CriterionReading> {
    const issue = issueJudgedAt(EARLY);
    const v = issue.verdicts.get(1)?.[0] as CarriedVerdict;
    issue.verdicts = new Map([[1, [{ ...v, covers }]]]);
    const served = await servedCarriagesOf('forge', new Map([[issue.id, issue]]), null, {
      releases: async () => [DEV_715, DEV_716],
      heldAncestry: async () => new Map(),
      ranges: async (ids) =>
        new Map(
          range716 && ids.includes(DEV_716.runId) ? [[DEV_716.runId, range716] as const] : [],
        ),
    });
    const [reading] = criterionReadingsAt(
      issue,
      HEAD,
      { judge: 'independent', judgedOn: null, served },
      DEV_716.version,
    );
    return reading as CriterionReading;
  }

  it('counts where the files between touch none of what it covers, recorded as carried naming them', async () => {
    const read = await onDev716From715(['packages/core/src/lessons/'], REPORTED_716);
    expect(read.view.proven, 'the later release descends from the earlier one').toBe(true);
    expect(read.view.unverified).toBeNull();
    expect(read.view.carried).toContain(`carried from \`${EARLY.slice(0, 12)}\``);
    expect(read.view.carried).toContain(`\`${FILE}\``);
  });

  it('is refused naming the file where one between falls under what it covers', async () => {
    const read = await onDev716From715(['packages/core/src/masters/'], REPORTED_716);
    expect(read.view.proven).toBe(false);
    expect(read.view.unverified).toContain(`\`${FILE}\``);
    expect(read.view.unverified).not.toContain('does not descend');
  });

  it('counts no pass declaring no paths where what changed was not read, naming why (ISS-2401 c2)', async () => {
    const read = await onDev716From715(null, null);
    expect(read.view.proven).toBe(false);
    expect(read.view.carried ?? null).toBeNull();
    expect(read.view.unverified).toContain('what changed between them was not read');
    expect(read.view.unverified).toContain(`counts at \`${EARLY.slice(0, 12)}\` alone`);
  });

  it('carries a pass declaring no paths over the read diff, naming its files (ISS-2401 c2)', async () => {
    const read = await onDev716From715(null, REPORTED_716);
    expect(read.view.proven).toBe(true);
    expect(read.view.carried).toContain(`\`${FILE}\``);
  });

  it('names that what changed was not read where the later release kept no range, and refuses a covering pass', async () => {
    const read = await onDev716From715(['packages/core/src/masters/'], null);
    expect(read.view.proven).toBe(false);
    expect(read.view.unverified).toContain('what changed between them was not read');
  });
});

describe('a later pass at an ancestor of the head supersedes an earlier fail (ISS-2403)', () => {
  const FAILED_AT = `60d795a99${'0'.repeat(31)}`;
  const PASSED_AT = `716f3a94e${'0'.repeat(31)}`;
  const PRIOR = release('0.90.0', FAILED_AT, []);
  const range: KeptRange = {
    ...changedIn([FILE], FAILED_AT, HEAD),
    commits: [
      { sha: HEAD, subject: 'chore: the head', paths: [FILE] },
      { sha: PASSED_AT, subject: 'fix: the failing criterion', paths: [FILE] },
    ],
  };

  it.each([
    [null, { standing: 'pass', proven: true }],
    [[FILE], { standing: 'unjudged', proven: false }],
  ])('sidpeak 0.91.0, the pass covering %s: never read as failing', async (covers, read) => {
    const issue = issueJudgedAt(PASSED_AT);
    const fixed = { ...(issue.verdicts.get(1)?.[0] as CarriedVerdict), covers };
    const failed: CarriedVerdict = {
      ...pass(FAILED_AT),
      verdict: 'fail',
      at: '2026-11-17T17:00:00Z',
    };
    issue.verdicts = new Map([[1, [fixed, failed]]]);
    const served = await servedCarriagesOf('forge', new Map([[issue.id, issue]]), null, {
      releases: async () => [PRIOR, DEV_716],
      heldAncestry: async () => new Map(),
      ranges: async (ids) =>
        new Map(ids.includes(DEV_716.runId) ? [[DEV_716.runId, range] as const] : []),
    });
    const [reading] = criterionReadingsAt(
      issue,
      HEAD,
      { judge: 'independent', judgedOn: null, served },
      DEV_716.version,
    );
    expect(reading?.view).toMatchObject(read);
  });
});

describe('a pass at the release head supersedes a fail, where the judged build is behind it (ISS-2403)', () => {
  const STALE = `60d795a99${'0'.repeat(31)}`;

  it('sidpeak 0.91.0: fail at the stale build, counted pass at the head the release merges', () => {
    const issue = issueJudgedAt(HEAD);
    const failed: CarriedVerdict = { ...pass(STALE), verdict: 'fail', at: '2026-11-17T17:00:00Z' };
    issue.verdicts = new Map([[1, [issue.verdicts.get(1)?.[0] as CarriedVerdict, failed]]]);
    const [reading] = criterionReadingsAt(
      issue,
      STALE,
      { judge: 'independent', judgedOn: null, served: null },
      DEV_716.version,
      null,
      new Set([HEAD]),
    );
    expect(reading?.view).toMatchObject({ standing: 'pass', proven: true });
  });
});

describe('a later pass at an ancestor of the head counts before the release ships (ISS-2403 c17)', () => {
  const FAILED_AT = `60d795a99${'0'.repeat(31)}`;
  const PASSED_AT = `716f3a94e${'0'.repeat(31)}`;
  const OPEN = { runId: 'run-0.91.0', version: '0.91.0', heads: [], issueIds: [ISSUE_ID] };
  const listing = (sha: string): KeptRange => ({
    ...changedIn([FILE], FAILED_AT, HEAD),
    commits: [{ sha, subject: 'fix: the failing criterion', paths: [FILE] }],
  });

  async function unshipped(
    build: string,
    range: KeptRange | null,
    heads: Set<string> = new Set(),
    open: OpenReleaseRun = OPEN,
    kept: Map<string, Carriage> = new Map(),
  ) {
    const issue = issueJudgedAt(PASSED_AT);
    const failed: CarriedVerdict = {
      ...pass(FAILED_AT),
      verdict: 'fail',
      at: '2026-11-17T07:43:00Z',
    };
    issue.verdicts = new Map([[1, [issue.verdicts.get(1)?.[0] as CarriedVerdict, failed]]]);
    const served = await servedCarriagesOf('sidpeak', new Map([[issue.id, issue]]), null, {
      releases: async () => [],
      open: async () => [open],
      heldAncestry: async () => kept,
      ranges: async (ids) =>
        new Map(range && ids.includes(OPEN.runId) ? [[OPEN.runId, range] as const] : []),
    });
    const [reading] = criterionReadingsAt(
      issue,
      build,
      { judge: 'independent', judgedOn: null, served },
      OPEN.version,
      null,
      heads,
    );
    return reading?.view;
  }

  it('sidpeak 0.91.0 awaiting approval: the pass at 716f3a94e supersedes the fail at 60d795a99, read at the head', async () => {
    expect(await unshipped(HEAD, listing(PASSED_AT))).toMatchObject({
      standing: 'pass',
      proven: true,
    });
  });

  it('and read at the older build, where the release records the head beside it', async () => {
    const view = await unshipped(FAILED_AT, listing(PASSED_AT), new Set([HEAD]));
    expect(view).toMatchObject({ standing: 'pass', proven: true });
  });

  it('a release merging requests, which reports no range: the kept host answer that its head descends from the pass, with no files read between them, carries nothing', async () => {
    const merging = { ...OPEN, heads: [HEAD] };
    const kept = new Map([
      [carriageKey(PASSED_AT, HEAD), { kind: 'descends' as const, by: 'the source host' }],
    ]);
    const view = await unshipped(HEAD, null, new Set([HEAD]), merging, kept);
    expect(view?.proven).toBe(false);
    expect((await unshipped(HEAD, null, new Set([HEAD]), merging))?.proven).toBe(false);
  });

  it('a release merging requests names the head of each step as one it records, beside its owed tag', () => {
    const run = {
      id: OPEN.runId,
      version: OPEN.version,
      status: 'running',
      releasedAt: null,
      roster: { issueIds: [ISSUE_ID] },
      metadata: {
        source: 'release-batch',
        changeRequests: [
          { pullRequestId: 'pr-1', host: 'github', number: 7, headSha: HEAD, issueIds: [ISSUE_ID] },
        ],
      },
    };
    expect(openReleaseOf(run)?.heads).toEqual([HEAD]);
    expect(openReleaseOf({ ...run, releasedAt: new Date() })).toBeNull();
  });

  it('approval asked at the older build that failed: the head its range reported, carried on its owed tag, is one of its heads', () => {
    const reported = headsOf({
      commit: null,
      approvals: [{ evidence: { commit: FAILED_AT } }],
      attempts: [],
      tag: { commit: HEAD },
    });
    expect(reported).toEqual(new Set([FAILED_AT, HEAD]));
  });

  it('a pass at a commit the release does not show it holds supersedes nothing', async () => {
    const view = await unshipped(HEAD, listing('f'.repeat(40)));
    expect(view?.proven).toBe(false);
    expect(view?.standing).not.toBe('pass');
  });
});

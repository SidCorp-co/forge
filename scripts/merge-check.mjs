#!/usr/bin/env node
// The merge check, dev's whole gate before a merge (Issue to release r20 `rule-merge`; REQ-36 BC-9,
// BC-15, BC-17; ISS-472). On the change as it would land — HEAD containing the latest base — it runs
// only: the typecheck, the direct tests of the touched files in every package, the direct core
// integration tests, the issue's kept probes run against the change (`lib/merge-probes.mjs`), and
// `pnpm verify`. The suite runs once per landing (ISS-2093): outside CI the full lane takes the tests
// from `ci-passed` on HEAD, green or refused CI_EVIDENCE_* (`lib/ci-evidence.mjs`), and runs only what
// no job of that run covered. Before tests and before verify it rebuilds the packages they load from
// dist, or stops PACKAGE_BUILD_STALE (`lib/package-builds.mjs`, ISS-587, ISS-679); a checkout with no
// install is refused NOT_INSTALLED, a bad `.forge/high-impact-paths.json` by its HIGH_IMPACT_* names,
// exit 1 (ISS-1061). No import-graph widening, no whole-suite fallback. It writes
// the report the tracker records on the issue — each check with its kind and duration, recorded once
// (ISS-474) — which the merge mark then asks for. On the fast lane (REQ-39 BC-7: a change a person
// approved in its live preview) it runs the typecheck and the direct tests only, and the report names
// the change's patch id, which core holds to the one the approved preview served.
//
//   pnpm merge-check --probes <file>     against the latest origin/<base>, fetched first, running the
//                                        kept probes of the criteria the change claims, from the
//                                        issue's criteria read <file> (`GET /api/issues/:id/criteria`,
//                                        saved after the builder's verdicts); a criterion standing on
//                                        a pass, short or fail at a commit the base carries owes
//                                        none, and a fail standing there is named a standing fail
//   pnpm merge-check --probes <issue id>=<file> --probes <issue id>=<file> ...
//                                        a batch: each issue it lands by its id, with that issue's
//                                        criteria read; the report carries each one's probes and
//                                        standing under its id, recorded on each (ISS-1294,
//                                        `lib/merge-probes-batch.mjs`)
//   pnpm merge-check --probes none       a run that names no issue (CI's): it runs no probe, and core
//                                        refuses MERGE_PROBE_MISSING where the issue keeps one
//   pnpm merge-check --probe-origin <url>  the origin serving a build of the change: a command probe
//                                        reads it as FORGE_PROBE_ORIGIN, a request probe is sent to it
//   pnpm merge-check --since <sha>       a landing already on its base: the change since <sha>
//   pnpm merge-check --report <path>     where the report goes (default: the OS temp directory)
//   pnpm merge-check --lane fast         the fast lane: no integration tests, no probes, no verify
//
// A red integration test file is rerun once at the head and, where it stays red, once at the merge
// base in a worktree of its own (`lib/merge-check-reruns.mjs`, ISS-1120): red at the base too is
// base-red, green on the rerun is flaky, and neither refuses the change; the report names them apart.
//
// Exit 0: every check passed, or every red was base-red or flaky. 1: a check or probe is red, a probe is missing, or the change is behind
// its base. 2: it could not run.

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeTarget } from './lib/base-branch.mjs';
import { readCiEvidence, takeFromCi, testsFrom } from './lib/ci-evidence.mjs';
import {
  check,
  describeChecks,
  run,
  runDirectTests,
  runTypecheck,
  touchedBetween,
} from './lib/direct-test-run.mjs';
import { dieAs, gitOut, ROOT } from './lib/gate.mjs';
import { ghReader, repository } from './lib/github-reads.mjs';
import { readHighImpactPaths } from './lib/high-impact-paths.mjs';
import {
  behindRefusal,
  dirtyRefusal,
  emptyRefusal,
  highImpactVerdict,
  LANES,
  missingCheck,
  NOT_RUN_HERE,
  notRunOnLane,
  passedMessage,
  patchIdOf,
  redChecks,
  reportOf,
  verifyCommand,
  verifyEnv,
} from './lib/merge-check.mjs';
import { recordingExec, rerunLines, rerunReds } from './lib/merge-check-reruns.mjs';
import { originOf, probeRefusalLines } from './lib/merge-probes.mjs';
import { probeStandingLines, readProbesFlags, runProbesRead } from './lib/merge-probes-batch.mjs';
import {
  describeBuilds,
  installRefusal,
  rebuildPackages,
  verifyBuildsOwed,
} from './lib/package-builds.mjs';
import { openTestCache, testResultsOf } from './lib/test-cache.mjs';

const die = dieAs('merge-check');

const args = process.argv.slice(2);
const takes = new Set(['--since', '--report', '--lane', '--probes', '--probe-origin']);
for (const [i, a] of args.entries()) {
  if (a.startsWith('--') && !takes.has(a))
    die(
      `unknown flag ${a}; takes --probes <criteria.json | none> (a batch: --probes <issue id>=<criteria.json>, once per issue), --probe-origin <url>, --since <sha>, --report <path>, --lane <${LANES.join(' | ')}>`,
    );
  if (!a.startsWith('--') && !takes.has(args[i - 1])) die(`unexpected argument ${a}`);
}
const flagValue = (flag) => {
  const at = args.indexOf(flag);
  if (at === -1) return null;
  const v = args[at + 1];
  if (!v || v.startsWith('--')) die(`${flag} needs a value`);
  return v;
};
/** Every value a repeated flag was given, in order: `--probes` is given once per issue of a batch. */
const flagValues = (flag) =>
  args.flatMap((a, i) => {
    if (a !== flag) return [];
    const v = args[i + 1];
    if (!v || v.startsWith('--')) die(`${flag} needs a value`);
    return [v];
  });
for (const once of ['--since', '--report', '--lane', '--probe-origin'])
  if (flagValues(once).length > 1) die(`${once} is given once`);
const since = flagValue('--since');
const lane = flagValue('--lane') ?? 'full';
if (!LANES.includes(lane)) die(`--lane ${lane} is not a lane; the lanes are ${LANES.join(', ')}`);
const notInstalled = installRefusal(ROOT);
if (notInstalled) die(notInstalled);

// The kept probes, read before anything runs: a full-lane merge needs them (REQ-36 BC-9), and a run
// that cannot say whose they are says so with `none` rather than passing them by silence.
const probesFlags = flagValues('--probes');
const originFlag = flagValue('--probe-origin');
let probesRead = null;
let origin = null;
if (lane === 'fast') {
  if (probesFlags.length || originFlag !== null)
    die('the fast lane runs no probes (REQ-39 BC-7); drop --probes and --probe-origin');
} else {
  if (!probesFlags.length)
    die(
      "a merge runs its issue's kept probes: pass --probes <file>, the saved answer of " +
        '`GET /api/issues/<issue id>/criteria`, for a batch --probes <issue id>=<file> once per issue, ' +
        'or --probes none for a run that names no issue',
    );
  const read = readProbesFlags(probesFlags);
  if (read.refusal) die(read.refusal);
  probesRead = read;
  if (originFlag !== null) {
    const o = originOf(originFlag);
    if (o.refusal) die(o.refusal);
    origin = o.origin;
  }
}

const git = (...a) => {
  const out = gitOut(a, ROOT);
  if (out === null) die(`git ${a.join(' ')} failed`);
  return out.trim();
};

const head = git('rev-parse', 'HEAD');
const dirty = dirtyRefusal(git('status', '--porcelain', '--untracked-files=all'));
if (dirty) die(dirty);

// The high-impact list held to the tree HEAD holds (the checkout is clean), on every lane, before
// anything runs: a stale or malformed list is this change's red, by its own names (ISS-1061).
const highImpact = highImpactVerdict(readHighImpactPaths(ROOT));
if (highImpact.exit !== 0) {
  console.error(highImpact.line);
  process.exit(highImpact.exit);
}

const target = mergeTarget(ROOT);
if (target.refusal) die(`no base to check against: ${target.refusal}`);
const branch = target.branch;

let baseSha;
const checks = [];
if (since) {
  baseSha = git('rev-parse', '--verify', `${since}^{commit}`);
  if (
    spawnSync('git', ['merge-base', '--is-ancestor', baseSha, head], { cwd: ROOT }).status !== 0
  ) {
    die(`--since ${since} is not an ancestor of HEAD, so the change since it is not one landing`);
  }
  checks.push(
    check({
      name: 'rebased-on-base',
      kind: 'base',
      scope: branch,
      command: `landed: ${baseSha.slice(0, 12)}..${head.slice(0, 12)} is already on ${branch}`,
      files: [],
      result: 'pass',
      startedAt: Date.now(),
      durationMs: 0,
    }),
  );
} else {
  const started = Date.now();
  const fetched = spawnSync('git', ['fetch', '--quiet', 'origin', branch], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (fetched.status !== 0) die(`git fetch origin ${branch} failed: ${fetched.stderr.trim()}`);
  baseSha = git('rev-parse', `refs/remotes/origin/${branch}`);
  const tipInHead =
    spawnSync('git', ['merge-base', '--is-ancestor', baseSha, head], { cwd: ROOT }).status === 0;
  const behind = behindRefusal({ branch, tip: baseSha, head, tipInHead });
  checks.push(
    check({
      name: 'rebased-on-base',
      kind: 'base',
      scope: branch,
      command: `git merge-base --is-ancestor origin/${branch} HEAD`,
      files: [],
      result: behind ? 'fail' : 'pass',
      startedAt: started,
      durationMs: Date.now() - started,
    }),
  );
  if (behind) {
    console.error(`merge-check: ${behind}`);
    process.exit(1);
  }
}

const touched = touchedBetween(ROOT, baseSha, head);
// the commits base..head, head included: core marks any of them on this check (REQ-79 BC-5)
const revList = gitOut(['rev-list', '--max-count=1000', `${baseSha}..${head}`], ROOT);
if (revList === null) die(`git rev-list ${baseSha.slice(0, 12)}..${head.slice(0, 12)} failed`);
const commits = revList.split('\n').filter(Boolean);
const empty = emptyRefusal({ branch, head, touched });
if (empty) die(empty);

const diff = spawnSync('git', ['diff', '--binary', baseSha, head], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 512 * 1024 * 1024,
});
if (diff.status !== 0) die(`git diff ${baseSha.slice(0, 12)} ${head.slice(0, 12)} failed`);
const printed = spawnSync('git', ['patch-id', '--stable'], {
  cwd: ROOT,
  input: diff.stdout,
  encoding: 'utf8',
});
const read = patchIdOf(printed.stdout ?? '');
if (read.refusal) die(read.refusal);
const patchId = read.id;

console.log(
  `merge-check: ${head.slice(0, 12)} against ${branch} at ${baseSha.slice(0, 12)}${since ? ' (landed)' : ''}, ${touched.length} file(s) touched, ${lane} lane, patch id ${patchId}`,
);
console.log(highImpact.line);

let ci = null;
if (testsFrom({ lane, env: process.env }) === 'ci') {
  const evidence = readCiEvidence(() => ghReader(repository()), { head, branch });
  if (evidence.refusal) {
    console.error(`merge-check: ${evidence.refusal}`);
    process.exit(evidence.exit);
  }
  console.log(
    `merge-check: ci-passed is green on this commit, its tests are not run again: ${evidence.url}`,
  );
  ci = (selected) => takeFromCi(evidence, selected);
}

checks.push(...runTypecheck(ROOT, { baseRef: baseSha, touched: touched.map((t) => t.path) }));
// No `narrow`: a test's @direct-test-when lines shorten the developer's run only, so every
// declaration selects here as written and a whole-tree test runs on every change under it (ISS-769).
// Each vitest run also writes its JSON report, so a red integration run names the files that went red.
const recording = recordingExec(run, ROOT);
const cache = openTestCache(ROOT, process.env, { head });
console.log(
  cache.enabled
    ? `merge-check: test cache on, ${cache.writes ? 'this run records passes' : 'this run only reads'}`
    : `merge-check: test cache off — ${cache.why}`,
);
const direct = runDirectTests(ROOT, {
  touched,
  integration: lane === 'full',
  narrow: false,
  exec: recording.exec,
  cache,
  ci,
});
// A package the tests load from its dist that cannot be rebuilt to its source stops the check here,
// before any test ran against the old build (ISS-587): exit 2, it could not run.
if (direct.refusal) die(direct.refusal);
checks.push(...direct.checks);
// Each red integration file, rerun once at the head and, where it stays red, once at the merge base
// (ISS-1120): red there too is base-red, green again is flaky, and neither is this change's red.
const mergeBase = git('merge-base', baseSha, head);
const rerun = rerunReds({
  root: ROOT,
  commonGitDir: git('rev-parse', '--path-format=absolute', '--git-common-dir'),
  head,
  base: mergeBase,
  checks,
  calls: recording.calls,
  exec: run,
});
recording.dispose();

// A criterion stands on a verdict at a commit this base carries (ISS-472 round 5): a commit git does
// not know, or one off the base, is not carried, so the criterion stays the change's and owes its probe.
const carried = (sha) =>
  spawnSync('git', ['merge-base', '--is-ancestor', sha, baseSha], { cwd: ROOT }).status === 0;
const probeRun =
  lane === 'full'
    ? await runProbesRead(probesRead, { root: ROOT, origin, carried })
    : { checks: [], bindings: [], missing: [], red: [], standing: [] };
checks.push(...probeRun.checks);

const built = [...direct.built];
if (lane === 'full') {
  // verify loads the same dist builds core's tests do, and a change that selected none of those tests
  // rebuilt nothing: it rebuilds what is left before verify starts, or stops as the tests do (ISS-679)
  const forVerify = rebuildPackages(ROOT, verifyBuildsOwed(built), { exec: run, stops: 'verify' });
  if (forVerify.refusal) die(forVerify.refusal);
  built.push(...forVerify.built);
  // A landed run hands verify the landing's base: the base branch's tip is HEAD there, and every
  // delta-scoped gate would otherwise measure an empty change (ISS-472 round 3).
  const landedSince = since ? baseSha : null;
  const verify = run(['pnpm', 'verify'], ROOT, {
    env: verifyEnv({ branch, since: landedSince, env: process.env }),
  });
  checks.push(
    check({
      name: 'verify',
      kind: 'conformance',
      scope: 'workspace',
      command: verifyCommand({ branch, since: landedSince }),
      files: [],
      result: verify.ok ? 'pass' : 'fail',
      startedAt: verify.startedAt,
      durationMs: verify.durationMs,
    }),
  );
}

const missing = missingCheck(checks, lane);
if (missing)
  die(
    `the run made no \`${missing}\` check, which every merge needs; this is a defect of the script`,
  );

const report = reportOf({
  branch,
  baseSha,
  head,
  mode: since ? 'landed' : 'pre-merge',
  touched,
  checks,
  probes: probeRun.bindings,
  standing: probeRun.standing,
  issues: probeRun.issues ?? null,
  reruns: rerun.reruns,
  testResults: testResultsOf({ checks, inherited: direct.inherited, reruns: rerun.reruns }),
  lane,
  patchId,
  commits,
});
const path = flagValue('--report') ?? join(tmpdir(), `forge-merge-check-${head.slice(0, 12)}.json`);
writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);

console.log('\nmerge-check: what ran');
for (const line of describeBuilds(built)) console.log(line);
for (const line of describeChecks(checks)) console.log(line);
for (const n of [...notRunOnLane(lane), ...NOT_RUN_HERE])
  console.log(`  not run here: ${n.name} — ${n.why} (${n.owner})`);
for (const line of probeStandingLines(probeRun, `${branch} at ${baseSha.slice(0, 12)}`))
  console.log(`  ${line}`);
if (direct.untested.length) {
  console.log(
    `  no direct test reaches: ${direct.untested.join(', ')}\n  (a test guarding one by path declares it with \`@direct-test-of <path>\`)`,
  );
}

if (rerun.reruns.length || rerun.unclassed.length) {
  console.log('\nmerge-check: integration reds rerun at the head and the merge base (ISS-1120)');
  for (const line of rerunLines(rerun.reruns)) console.log(line);
  for (const line of rerun.unclassed) console.log(`  unclassed ${line}`);
}

const red = redChecks(checks, rerun.reruns);
const probeFaults = probeRefusalLines(probeRun);
for (const line of probeFaults) console.error(`\nmerge-check: ${line}. Report: ${path}`);
if (red.length) {
  console.error(
    `\nmerge-check: MERGE_CHECK_RED — ${red.map((c) => `${c.name} (${c.scope})`).join(', ')}. Report: ${path}`,
  );
}
if (red.length || probeFaults.length) process.exit(1);
console.log(
  `\n${passedMessage({ mode: report.mode, branch, baseSha, head, path, issues: report.issues })}`,
);

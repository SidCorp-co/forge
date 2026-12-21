#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baseRef } from './lib/base-branch.mjs';
import { ROOT } from './lib/gate.mjs';
import { notRunHereLines } from './lib/not-run-here.mjs';
import { absentPrerequisites, blockedAside, remedyLines } from './lib/prerequisite.mjs';
import { CHEAP_BUDGET_SECONDS, CHECKS, CI_PARITY, cheapChecks } from './lib/verify-checks.mjs';
import { markFor, tally, tallyLine } from './lib/verify-report.mjs';

const CI_PATH = join(ROOT, '.github', 'workflows', 'ci.yml');
const MANIFEST_PATH = join(ROOT, '.forge', 'conformance.json');
const COMPOSITE_PATH = join(ROOT, '.github', 'actions', 'setup-workspace', 'action.yml');

const CI_COVERAGE = {
  'node scripts/check-honest-costs.mjs': 'verify',
  'node scripts/check-status-tuples.mjs --all': 'verify',
  'node scripts/check-doc-citations.mjs --all': 'verify',
  'node scripts/check-pattern-catalog.mjs': 'verify',
  'node scripts/check-release-record.mjs': 'verify',
  'node scripts/check-retired-model.mjs': 'verify',
  'node scripts/check-pat-surface.mjs': 'verify',
  'node scripts/check-api-contracts.mjs': 'verify',
  'node scripts/check-source-language.mjs --all': 'verify',
  'node scripts/check-copy-budget.mjs': 'verify',
  'node scripts/check-test-signal.mjs --all': 'verify',
  'node scripts/check-comment-budget.mjs': 'verify',
  'node scripts/check-provider-literals.mjs --all': 'verify',
  'node scripts/check-integration-declarations.mjs --all': 'verify',
  'node scripts/check-outbox-consumers.mjs': 'verify',
  'node scripts/check-lazy-module-init.mjs --all': 'verify',
  'node scripts/check-migration-order.mjs': 'verify',
  'node scripts/conformance-status.mjs': 'verify',
  'node scripts/conformance-audit.mjs': 'verify',
  'node scripts/verify.mjs --ci-parity': 'verify, as its own final check',
  'node scripts/check-archmap-ready.mjs':
    'verify, as the `archmap-resolver` prerequisite the archmap check declares in `needs`',
  './.forge/archmap/archmap check': 'verify',
  'node scripts/check-module-boundaries.mjs': 'verify',
  'node scripts/check-module-shape.mjs': 'verify',
  'node scripts/check-root-dependencies.mjs': 'verify',
  'node scripts/check-hand-kept-inventories.mjs': 'verify',
  'node scripts/check-teaching-literals.mjs': 'verify',
  'node scripts/check-test-reachability.mjs': 'verify',
  'node scripts/check-outside-reads.mjs': 'verify',
  'node scripts/check-explained-outcomes.mjs': 'verify',
  'pnpm exec biome check scripts': 'verify',
  'pnpm --filter @forge/core lint': 'verify',
  'pnpm --filter @forge/observability lint': 'verify',
  // The typecheck left verify on 2026-10-10: merge-check runs tc-changed before verify, so verify's
  // own core typecheck was the same check twice on every dev merge.
  'pnpm --filter @forge/core typecheck':
    'pnpm typecheck, and tc-changed inside pnpm test:changed / pnpm merge-check',
  'pnpm --filter @forge/contracts typecheck':
    'pnpm typecheck, and tc-changed inside pnpm test:changed / pnpm merge-check',
  'pnpm --filter web-v2 typecheck':
    'pnpm typecheck, and tc-changed inside pnpm test:changed / pnpm merge-check',
  'pnpm --filter @forge/core typecheck:test':
    'pnpm typecheck:test, and tc-changed inside pnpm test:changed / pnpm merge-check (ISS-754)',
  'pnpm --filter web-v2 typecheck:test':
    'pnpm typecheck:test, and tc-changed inside pnpm test:changed / pnpm merge-check (ISS-754)',
  'pnpm --filter web-v2 lint': 'verify',
  'pnpm --filter @forge/contracts test': 'pnpm test',
  'pnpm --filter web-v2 test': 'pnpm test',
  'pnpm --filter web-v2 build': 'pnpm build',
  'pnpm --filter @forge/core test': 'pnpm test',
  'pnpm --filter @forge/core build': 'pnpm build',
  'pnpm --filter @forge/core test:integration:ci': 'pnpm --filter @forge/core test:integration',
  'Install the pinned Rust toolchain':
    "verify's scripts/check-runner-gates.mjs, which refuses by name to run under any rustc but the one rust-toolchain.toml pins (ISS-965)",
  'Lockfile sync + fmt + clippy + test':
    "verify's scripts/check-runner-gates.mjs for the lockfile, fmt and clippy when packages/runner changed, and pnpm test:changed / pnpm merge-check for the touched modules' own tests — the runner's whole suite runs in this job on main and in a whole-suite run, never in verify (ISS-472)",
  'node scripts/check-whole-tree-gates.mjs --run':
    'verify, the declarations half; pnpm test runs the declared files themselves',
  'pnpm --filter @forge/core oasdiff:fetch':
    'the whole-tree job fetches the pinned oasdiff its declared oasdiff-yaml.test.ts runs (ISS-1619); locally `pnpm --filter @forge/core oasdiff:fetch` then OASDIFF_BIN, never part of verify',
  'node scripts/build-images.mjs':
    'pnpm images, which verify does NOT run — it needs a docker daemon',
  'Cross-target clippy for Windows and macOS':
    "the ubuntu runner job only — scripts/check-runner-gates.mjs clippies this box's own target",
  'Check Markdown links': 'docs job, gaurav-nelson/github-action-markdown-link-check',
  'Whether a pull_request run already proved this exact tree':
    "nothing local — it reads the event and the commit's parent count, which exist only on CI",
  'Require every CI job to have passed or been skipped': 'the ci-passed gate itself',
  'Require every job of the whole suite to have succeeded':
    'the whole-suite job itself, nightly and on a cut commit — no local run is the whole suite on one commit; scripts/lib/whole-suite-cli.test.mjs runs its shell as written',
  'Name the merge that turned the whole suite red':
    'suite-bisect, on a red whole-suite run only — it reads what CI recorded, which exists only on GitHub',
  'Start the whole suite on every other gated branch':
    'nightly-fanout, on a schedule only — it dispatches runs on GitHub',
  'Run the merge check':
    'pnpm merge-check, which runs verify itself after the typecheck and the direct tests (ISS-472)',
  'Whether the change touches the runner':
    'nothing local — it decides whether the merge-check job installs Rust, which a box already has',
  "Install tmux and bubblewrap for the runner's direct tests":
    "nothing local — a box running the runner's tests has them, and the tests fail naming either one where it is absent",
};

function git(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The ref the scope was taken against, for the lines that report what a check measured. */
let BASE_REF = null;

/** The merge-base with the branch this change will land on, or why there is none. */
function mergeBase() {
  const target = baseRef(ROOT);
  if (target.refusal) return { refusal: target.refusal };
  BASE_REF = target.landedSince
    ? `${target.ref.slice(0, 12)}, the base of a landing already on ${target.branch}`
    : target.ref;
  const base = git(['merge-base', target.ref, 'HEAD']);
  if (base === null) {
    return {
      refusal:
        `\`git merge-base ${target.ref} HEAD\` failed, so no check can be scoped. Fetch it:\n` +
        `  git fetch origin ${target.branch}`,
    };
  }
  return { base };
}

function assertEverySkipIsCovered() {
  const declared = CHECKS.filter((c) => c.skipIf);
  if (declared.length === 0) return;
  const steps = ciSteps();
  if (steps === null || steps.length === 0) {
    console.error(
      'verify: cannot read the steps out of .github/workflows/ci.yml, so no `skipIf` warrant\n' +
        'can be checked. Exit 2 — a skip whose CI cover cannot be confirmed is not a skip.\n',
    );
    process.exit(2);
  }
  const unwarranted = declared.filter((c) => !steps.includes(c.coveredBy));
  if (unwarranted.length === 0) return;
  console.error(`\nverify: ${unwarranted.length} check(s) may skip on a warrant nothing proves:`);
  for (const c of unwarranted) {
    console.error(`  ${c.label}: coveredBy ${c.coveredBy ? `\`${c.coveredBy}\`` : 'not declared'}`);
  }
  console.error(
    '\nA check that skips locally is claiming CI measures it instead. Declare `coveredBy` with\n' +
      'the ci.yml step that does, word for word — or drop the `skipIf`, because a skip nobody\n' +
      'can trace to a step that runs is exit 0 over an assertion nothing asserted. Exit 2.\n',
  );
  process.exit(2);
}

function assertEveryCheckProvesScan() {
  const unproven = [...CHECKS, CI_PARITY].filter((c) => !c.scanned).map((c) => c.label);
  if (unproven.length === 0) return;
  console.error(
    `verify: ${unproven.length} check(s) declare no \`scanned\` pattern: ${unproven.join(', ')}\n` +
      "Each must match its own checker's success line, so an empty scope reads as exit 2\n" +
      'rather than as a pass. Exit 2 — this script cannot vouch for a run it cannot audit.\n',
  );
  process.exit(2);
}

function verdict(check, status, out) {
  if (status === 2) {
    return {
      ...check,
      code: 2,
      condition: 'blocked',
      out,
      why: 'could not run — the checker says so; its reason is below',
    };
  }

  if (check.skipIf?.test(out)) {
    return {
      ...check,
      code: status ?? 0,
      condition: 'skipped',
      out,
      note: `skipped — not reproducible here; \`${check.coveredBy}\` covers it in CI`,
    };
  }
  if (check.scanned) {
    const m = out.match(check.scanned);
    if (!m) return { ...check, code: 2, out, why: 'no file count in output — cannot prove it ran' };
    const n = Number(m[1]);
    if (n === 0 && !check.scopeMayBeEmpty) {
      return { ...check, code: 2, out, why: 'scanned 0 files — a scope nobody could compute' };
    }
    // What a PASSING check still has to say. `out` is printed only for a non-zero exit,
    // so a checker whose job is partly to report — a worklist, a scope it could not
    // measure — is silent on exactly the runs that are meant to carry it onward.
    const carried = check.carries ? out.match(check.carries)?.[1] : undefined;
    const note = n === 0 ? `no diff against ${BASE_REF} — nothing to scope` : carried;
    return { ...check, code: status ?? 1, out, files: n, note };
  }
  return { ...check, code: status ?? 1, out };
}

function runCheck(check, base, env = process.env) {
  const missing = absentPrerequisites(ROOT, check.needs);
  if (missing.length > 0) {
    return Promise.resolve({
      ...check,
      code: 2,
      condition: 'blocked',
      missing,
      why: blockedAside(missing),
    });
  }

  const cmd = check.cmd.map((a) => (a === '@@MERGE_BASE@@' ? base : a));
  if (cmd.includes('@@MERGE_BASE@@') || (check.scopeMayBeEmpty && base === null)) {
    return Promise.resolve({
      ...check,
      code: 2,
      condition: 'blocked',
      why: 'no base revision available — cannot scope the diff',
    });
  }
  const argv = check.json ? [...cmd, '--json'] : cmd;
  return new Promise((done) => {
    const child = spawn(argv[0], argv.slice(1), { cwd: ROOT, env });
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      out += d;
    });
    child.on('error', (err) =>
      done({
        ...check,
        code: 2,
        condition: 'blocked',
        out,
        why: `could not spawn: ${err.message}`,
      }),
    );
    child.on('close', (status) => done({ ...verdict(check, status, out), status }));
  });
}

function groupGate() {
  const tails = new Map();
  return async (group, fn) => {
    if (!group) return fn();
    const prev = tails.get(group) ?? Promise.resolve();
    let release;
    tails.set(
      group,
      prev.then(
        () =>
          new Promise((r) => {
            release = r;
          }),
      ),
    );
    await prev;
    try {
      return await fn();
    } finally {
      release?.();
    }
  };
}

async function runAll(checks, base, width, env = process.env) {
  const results = new Array(checks.length);
  const tty = process.stdout.isTTY;
  const inGroup = groupGate();
  let next = 0;
  let landed = 0;
  const worker = async () => {
    for (let i = next++; i < checks.length; i = next++) {
      results[i] = await inGroup(checks[i].exclusive, () => runCheck(checks[i], base, env));
      landed += 1;
      if (tty) process.stdout.write(`  … ${landed}/${checks.length} checks${' '.repeat(20)}\r`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, checks.length) }, worker));
  if (tty) process.stdout.write(`${' '.repeat(48)}\r`);
  return results;
}

function ciSteps() {
  if (!existsSync(CI_PATH)) return null;
  const lines = readFileSync(CI_PATH, 'utf8').split('\n');
  const steps = [];
  for (const line of lines) {
    const run = line.match(/^\s+- run:\s+(\S.*?)\s*$/);
    if (run && run[1] !== '|') steps.push(run[1]);
    const named = line.match(/^\s+- name:\s+(\S.*?)\s*$/);
    if (named) steps.push(named[1]);
  }
  return steps;
}

/**
 * Every ci.yml job `ci-passed` does not need, with the steps it runs and the platforms its matrix
 * names, and the steps only such a job runs. A step a gating job also runs is gated, whichever
 * other job shares it — but the job running it after the merge is still listed, because it runs
 * that step somewhere the gating job does not.
 */
function jobsAfterTheMerge() {
  const none = { jobs: [], onlyAfter: new Set(), wholeSuite: [] };
  if (!existsSync(CI_PATH)) return none;
  const text = readFileSync(CI_PATH, 'utf8');
  const needs = /ci-passed:[\s\S]*?needs:\s*\[([^\]]*)\]/.exec(text);
  if (!needs) return none;
  const gating = new Set(needs[1].split(',').map((s) => s.trim()));
  const lines = text.split('\n');
  const byJob = new Map();
  let job = null;
  for (const line of lines.slice(lines.findIndex((l) => /^jobs:\s*$/.test(l)) + 1)) {
    const head = line.match(/^ {2}([\w-]+):\s*$/);
    if (head) {
      job = head[1];
      byJob.set(job, { job, steps: [], os: [] });
    }
    if (!job || job === 'ci-passed') continue;
    const os = line.match(/^\s+os:\s*\[([^\]]*)\]\s*$/);
    if (os) byJob.get(job).os = os[1].split(',').map((s) => s.trim());
    const step = line.match(/^\s+- (?:run|name):\s+(\S.*?)\s*$/);
    if (step && step[1] !== '|') byJob.get(job).steps.push(step[1]);
  }
  byJob.delete('ci-passed');
  const all = [...byJob.values()];
  const gated = new Set(all.filter((j) => gating.has(j.job)).flatMap((j) => j.steps));
  const whole = new Set(wholeSuiteJobs());
  const jobs = all.filter((j) => !gating.has(j.job) && !whole.has(j.job));
  const onlyAfter = new Set(jobs.flatMap((j) => j.steps).filter((step) => !gated.has(step)));
  return { jobs, onlyAfter, wholeSuite: all.filter((j) => whole.has(j.job)) };
}

/** The jobs `.forge/conformance.json` `$wholeSuite` declares: they run in a whole-suite run only. */
function wholeSuiteJobs() {
  if (!existsSync(MANIFEST_PATH)) return [];
  return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')).$wholeSuite?.jobs ?? [];
}

function ciGateParity() {
  const text = readFileSync(CI_PATH, 'utf8');
  const needs = /ci-passed:[\s\S]*?needs:\s*\[([^\]]*)\]/.exec(text);
  if (!needs)
    return { code: 2, why: 'cannot find ci-passed.needs — the parser, not the workflow, is wrong' };
  const declared = needs[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const asserted = [
    ...text.matchAll(/"([a-z0-9-]+):\$\{\{\s*needs\.[a-z0-9-]+\.result\s*\}\}"/g),
  ].map((m) => m[1]);
  const unasserted = declared.filter((j) => j !== 'changes' && !asserted.includes(j));
  if (unasserted.length === 0) return { code: 0, count: declared.length };
  return { code: 1, unasserted };
}

function composedGuardParity() {
  if (!existsSync(COMPOSITE_PATH)) {
    return { code: 2, why: 'cannot find .github/actions/setup-workspace/action.yml' };
  }
  const runs = [...readFileSync(COMPOSITE_PATH, 'utf8').matchAll(/^\s+run:\s+(\S.*?)\s*$/gm)].map(
    (m) => m[1],
  );
  if (runs.length === 0) {
    return { code: 2, why: 'parsed 0 run steps out of the composite — the parser, not the action' };
  }
  const guard = runs.findIndex((r) => r.includes('check-lockfile-transport.mjs'));
  const install = runs.findIndex((r) => r.startsWith('pnpm install'));
  if (install < 0)
    return { code: 2, why: 'the composite runs no `pnpm install` — the parser again' };
  if (guard < 0)
    return { code: 1, why: 'the composite no longer runs check-lockfile-transport.mjs' };
  if (guard >= install) {
    return {
      code: 1,
      why:
        guard === install
          ? 'the composite runs check-lockfile-transport.mjs and `pnpm install` in one step, where their order cannot be read'
          : 'the composite runs check-lockfile-transport.mjs AFTER `pnpm install`',
    };
  }
  return { code: 0 };
}

/** `said` collects the success line, which the report reads the step count from. */
function ciParity(quiet, said = []) {
  const steps = ciSteps();
  if (steps === null) {
    console.error('ci-parity: .github/workflows/ci.yml not found');
    return 2;
  }
  if (steps.length === 0) {
    console.error(
      'ci-parity: parsed 0 steps out of ci.yml — the parser, not the workflow, is wrong',
    );
    return 2;
  }
  const gate = ciGateParity();
  if (gate.code !== 0) {
    console.error(
      `\nci-parity: ${gate.why ?? `${gate.unasserted.length} job(s) in ci-passed.needs that ci-passed never asserts:`}`,
    );
    for (const j of gate.unasserted ?? []) console.error(`  ${j}`);
    console.error(
      '\n`ci-passed` runs `if: always()`. A job it needs but never names in the result',
    );
    console.error('loop completes, is ignored, and cannot block the merge — the gate reads as');
    console.error('enforced and is not. Add it to the loop in .github/workflows/ci.yml.\n');
    return gate.code;
  }

  const composed = composedGuardParity();
  if (composed.code !== 0) {
    console.error(`\nci-parity: ${composed.why}`);
    console.error(
      '\nEvery job that installs the workspace reaches `pnpm install` through that composite,\n' +
        'and the lockfile entry the checker refuses is the one that kills the install — so a\n' +
        'check placed after it never runs at all. Six jobs died inside the install with exit 128\n' +
        'and nothing named the cause for two days (ISS-1045). Restore the step between\n' +
        '`actions/setup-node` and `pnpm install` in .github/actions/setup-workspace/action.yml.\n',
    );
    return composed.code;
  }

  const missing = steps.filter((s) => !(s in CI_COVERAGE));
  if (missing.length === 0) {
    said.push(`ci-parity: ${steps.length} CI step(s) declared, ${gate.count} gate job(s) asserted`);
    if (!quiet) console.log(said.at(-1));
    return 0;
  }
  console.error(`\nci-parity: ${missing.length} CI step(s) not declared in CI_COVERAGE:`);
  for (const m of missing) console.error(`  ${m}`);
  console.error('\nAdd each to CI_COVERAGE in scripts/verify.mjs — either "verify" (this script');
  console.error('runs it) or the root script that does. An undeclared step is a gate that CI');
  console.error('enforces and `pnpm verify` silently skips.\n');
  return 1;
}

/** One post-merge job as a line: its name, its platforms, and what each step is locally or in CI. */
function afterMergeLine({ job, steps, os }) {
  const what = steps.map((step) => {
    const local = CI_COVERAGE[step];
    return local && !local.startsWith('verify') ? local : step;
  });
  return `${job}${os.length > 0 ? ` (${os.join(', ')})` : ''}: ${what.join('; ')}`;
}

function reportNotRunHere() {
  const { jobs, onlyAfter, wholeSuite } = jobsAfterTheMerge();
  const elsewhere = Object.entries(CI_COVERAGE)
    .filter(([, where]) => !where.startsWith('verify'))
    .filter(([step]) => RUN_ELSEWHERE_HINT.some((h) => step.includes(h)));
  const lines = notRunHereLines(
    elsewhere.filter(([step]) => !onlyAfter.has(step)).map(([, where]) => where),
    jobs.map(afterMergeLine),
    OFF_TREE_CHECKS,
    wholeSuite.map(afterMergeLine),
  );
  for (const line of lines) console.log(line);
}

/**
 * Checks that gate a merge and have no step in `ci.yml` for `--ci-parity` to find.
 *
 * CodeQL runs from GitHub's default setup, so nothing in this tree declares it and nothing here can
 * run it. It went unnamed until an alert on a test helper held a PR whose own `ci-passed` was green
 * (ISS-1153). Named here rather than measured, because naming it is the whole of what this checkout
 * can do about it.
 */
const OFF_TREE_CHECKS = [
  'CodeQL — no workflow file here and not runnable locally; read its alerts on the PR',
];

const RUN_ELSEWHERE_HINT = [
  'test:integration',
  'web-v2',
  '@forge/core test',
  '@forge/core build',
  'typecheck',
  'build-images',
];

function reportBlocked(results) {
  const blocked = results.filter((r) => r.condition === 'blocked');
  if (blocked.length === 0) return;
  const remedies = [...new Set(blocked.flatMap((r) => remedyLines(r.missing ?? [])))];
  console.log(
    `\n  ${blocked.length} check(s) could not run. This is a report about THIS CHECKOUT,\n` +
      '  not a verdict on the repo — no rule below was measured, so none of them is\n' +
      '  claimed broken. Exit 2 all the same: a gate that did not run is not a pass.',
  );
  for (const line of remedies) console.log(`    ${line}`);
  if (remedies.length === 0) {
    console.log('    each names its own reason in its output below');
  }
}

function report(results, { code: parityCode, said }) {
  const counted = parityCode === 0 ? said.join('\n').match(CI_PARITY.scanned) : null;
  const parity = parityCode === 0 && !counted ? 2 : parityCode;
  const parityAside =
    parityCode === 0 && !counted
      ? '  printed no step count, so what it read is unknown'
      : counted
        ? `  ${counted[1]} ${CI_PARITY.unit}`
        : '';
  const width = Math.max(...results.map((r) => r.label.length), 18);
  console.log('');
  for (const r of results) {
    const mark = markFor(r);
    const files = r.files === undefined ? '' : `${r.files} ${r.unit ?? 'files'}`;
    const aside = r.why ?? r.note;
    console.log(
      `  ${mark}  ${r.axis.padEnd(10)} ${r.label.padEnd(width)}  ${files}${aside ? `  ${aside}` : ''}`,
    );
  }
  console.log(
    `  ${parity === 0 ? 'ok  ' : 'FAIL'}  ${'meta'.padEnd(10)} ${CI_PARITY.label.padEnd(width)}${parityAside}`,
  );
  console.log(`\n  ${tallyLine(tally([...results, { code: parity }]))}`);
  reportBlocked(results);
  reportNotRunHere();

  const failed = results.filter((r) => r.code !== 0 && r.out !== undefined);
  for (const r of failed) {
    console.error(`\n${'─'.repeat(72)}\n${r.axis} · ${r.label}\n`);
    console.error((r.out ?? '').trimEnd());
  }

  const codes = [...results.map((r) => r.code), parity];
  if (codes.includes(2)) return 2;
  return codes.some((c) => c !== 0) ? 1 : 0;
}

const args = process.argv.slice(2);
const bad = args.filter((a) => a !== '--ci-parity' && a !== '--cheap');
if (bad.length) {
  console.error(`usage: verify.mjs [--ci-parity | --cheap]\nunknown: ${bad.join(' ')}`);
  process.exit(2);
}
const cheap = args.includes('--cheap');
if (cheap && args.includes('--ci-parity')) {
  console.error('usage: verify.mjs [--ci-parity | --cheap]\n--cheap and --ci-parity are two modes');
  process.exit(2);
}

assertEveryCheckProvesScan();
assertEverySkipIsCovered();

if (args.includes('--ci-parity')) process.exit(ciParity());

const scope = mergeBase();
if (scope.refusal) {
  console.error(`verify: ${scope.refusal}`);
  process.exit(2);
}
const base = scope.base;

// `--cheap` is the same gate before the land (ISS-2028): the checks that read this tree alone, which
// declare no prerequisite — no install, no build, no archmap resolver — read no other check's result
// and do not run cargo. `conformance levels` is one that does, so it stays with the full run, and a red
// the cheap run catches is the red its own check names (doc-citations, honest-costs), not a level.
const wanted = cheap ? cheapChecks() : CHECKS;
const startedAt = Date.now();
console.log(
  cheap
    ? `verify --cheap: ${wanted.length} of ${CHECKS.length} checks against ${base.slice(0, 8)} on ${BASE_REF} — the ones that need no install or build; \`pnpm merge-check\` and CI run all ${CHECKS.length}`
    : `verify: ${CHECKS.length} checks against ${base.slice(0, 8)} on ${BASE_REF} — every check, in the form the whole gate has always run it`,
);
const WIDTH = Number(process.env.VERIFY_CONCURRENCY) || 6;
// A check that reads the others' results (conformance-status, which measures each axis by the same
// probes) runs once they have exited, handed each exit status by its command line.
const first = wanted.filter((c) => !c.readsResults);
const last = wanted.filter((c) => c.readsResults);
const ran = await runAll(first, base, WIDTH);
const handOff = mkdtempSync(join(tmpdir(), 'verify-results-'));
const resultsFile = join(handOff, 'results.json');
writeFileSync(
  resultsFile,
  JSON.stringify(
    Object.fromEntries(
      ran.filter((r) => typeof r.status === 'number').map((r) => [r.cmd.join(' '), r.status]),
    ),
  ),
);
let after;
try {
  after = await runAll(last, base, WIDTH, { ...process.env, FORGE_VERIFY_RESULTS: resultsFile });
} finally {
  rmSync(handOff, { recursive: true, force: true });
}
const byCheck = new Map([
  ...first.map((c, i) => [c, ran[i]]),
  ...last.map((c, i) => [c, after[i]]),
]);
const results = wanted.map((c) => byCheck.get(c));

const said = [];
const exitCode = report(results, { code: ciParity(true, said), said });
if (cheap) {
  const took = Math.round((Date.now() - startedAt) / 1000);
  console.log(
    took > CHEAP_BUDGET_SECONDS
      ? `verify --cheap: ${took} s, over the ${CHEAP_BUDGET_SECONDS} s it states for itself on this box — the box is loaded, or a check grew; the answer above still stands`
      : `verify --cheap: ${took} s, within the ${CHEAP_BUDGET_SECONDS} s it states for itself on this box`,
  );
}
process.exit(exitCode);

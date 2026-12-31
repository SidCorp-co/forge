// @direct-test-of .github/workflows/ci.yml
// @direct-test-of scripts/whole-suite.mjs
// @direct-test-of scripts/cut-release.sh
// @gate-input whole-tree — it runs scripts/cut-release.sh under bash, which the guard cannot see
// into.
// The whole suite's shells, run as written: ci.yml's aggregate step, and its two doors against a
// throwaway repository and a stubbed `gh`:
// `scripts/cut-release.sh` refusing a cut whose commit has no green whole-suite run
// (RELEASE_SUITE_NOT_GREEN), and `scripts/whole-suite.mjs bisect` naming a planted breaking merge.
// The stub answers the GitHub reads from a planted record and logs every call, so a dispatch the
// cut should not have made shows in the log.

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const CI = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const AGGREGATE_NEEDS = /\n {2}whole-suite:\n[\s\S]*?needs:\s*\[([^\]]*)\]/;
const COPIED = [
  '.github/workflows/ci.yml',
  'scripts/cut-release.sh',
  'scripts/whole-suite.mjs',
  'scripts/lib/whole-suite.mjs',
  'scripts/lib/base-branch.mjs',
  'scripts/lib/gate.mjs',
  'scripts/lib/assemble-release.mjs',
  'scripts/lib/changelog-fragments.mjs',
];
const VERSION_FILES = [
  'package.json',
  'packages/core/package.json',
  'packages/contracts/package.json',
  'packages/argument-tree/package.json',
  'packages/observability/package.json',
  'packages/web-v2/package.json',
];

// The stub answers from the plan (or from `plan.before`, when given) until the cut sends a POST;
// after a dispatch it answers from `plan.dispatched`, after a rerun from `plan.rerun`. Each is a
// list of answers taken one per check-runs read, the last standing. `plan.moveOrigin` lands a commit on the bare origin as the
// dispatch is sent, as dev does while a whole suite runs: `file` and `content`, or `files`, each path
// to its new text or to null for a deletion.
const STUB = `#!${process.execPath}
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GH_STUB_LOG, JSON.stringify(args) + '\\n');
const plan = JSON.parse(fs.readFileSync(process.env.GH_STUB, 'utf8'));
const statePath = process.env.GH_STUB + '.state';
const state = fs.existsSync(statePath)
  ? JSON.parse(fs.readFileSync(statePath, 'utf8'))
  : { phase: 'before', reads: 0 };
const save = () => fs.writeFileSync(statePath, JSON.stringify(state));
if (args[0] !== 'api') process.exit(64);
const path = args.find((a) => a.startsWith('repos/'));
if (plan.unreadable) { process.stderr.write('HTTP 401: Bad credentials'); process.exit(1); }
if (args.includes('POST')) {
  if (plan.dispatchFails) process.exit(1);
  state.phase = /rerun-failed-jobs/.test(path) ? 'rerun' : 'dispatched';
  state.reads = 0;
  save();
  const move = plan.moveOrigin;
  if (move && state.phase === 'dispatched') {
    const git = (...a) => spawnSync('git', a, { cwd: move.cwd, encoding: 'utf8' });
    git('pull', '-q', 'origin', move.branch);
    const files = move.files ?? { [move.file]: move.content };
    for (const [rel, content] of Object.entries(files)) {
      const at = move.cwd + '/' + rel;
      if (content === null) fs.rmSync(at);
      else {
        fs.mkdirSync(require('node:path').dirname(at), { recursive: true });
        fs.writeFileSync(at, content);
      }
    }
    git('add', '-A');
    git('commit', '-q', '-m', move.subject);
    git('push', '-q', 'origin', move.branch);
  }
  process.exit(0);
}
if (/check-runs/.test(path)) { state.reads += 1; save(); }
const steps = [].concat(plan[state.phase] ?? (state.phase === 'before' ? plan : {}));
const now = steps[Math.min(Math.max(state.reads - 1, 0), steps.length - 1)];
let m;
if ((m = /commits\\/([0-9a-f]+)\\/check-runs/.exec(path))) {
  console.log(JSON.stringify({ check_runs: now.checkRuns?.[m[1]] ?? [] }));
} else if ((m = /workflows\\/ci\\.yml\\/runs\\?head_sha=([0-9a-f]+)/.exec(path))) {
  console.log(JSON.stringify({ workflow_runs: now.runs?.[m[1]] ?? [] }));
} else if ((m = /actions\\/runs\\/(\\d+)\\/jobs/.exec(path))) {
  console.log(JSON.stringify({ jobs: now.jobs?.[m[1]] ?? [] }));
} else { process.stderr.write('stub: no answer for ' + path); process.exit(1); }
`;

// The `forge-runner release range` the cut calls before it pushes (ISS-1649): it logs each call
// with the head origin's branch stood at then, refuses where the plan says, and on the call
// `plan.landOn` lands a commit on origin from another clone, as dev does while a cut runs.
const RUNNER_STUB = `#!${process.execPath}
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(process.env.RUNNER_STUB, 'utf8'));
const log = process.env.RUNNER_STUB + '.log';
const n = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\\n').filter(Boolean).length + 1 : 1;
const at = spawnSync('git', ['ls-remote', 'origin', 'refs/heads/' + plan.branch], { encoding: 'utf8' });
const originHead = at.stdout.split(/\\s/)[0];
fs.appendFileSync(log, JSON.stringify({ args, originHead }) + '\\n');
if (plan.refuse) { process.stderr.write(plan.refuse); process.exit(1); }
const move = plan.landOn === n ? plan.move : null;
if (move) {
  const git = (...a) => spawnSync('git', a, { cwd: move.cwd, encoding: 'utf8' });
  git('pull', '-q', 'origin', move.branch);
  fs.writeFileSync(move.cwd + '/' + move.file, move.content);
  git('add', '-A');
  git('commit', '-q', '-m', move.subject);
  git('push', '-q', 'origin', move.branch);
}
console.log(JSON.stringify({ state: 'read' }));
`;

const made = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sh(cwd, cmd, args, env = {}) {
  return spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
}

function git(cwd, ...args) {
  const r = sh(cwd, 'git', args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** The two release lines: dev's snapshot and main's release candidate, each from its last number. */
const DEV = { branch: 'dev', from: '0.4.0-dev.1', next: '0.4.0-dev.2', tag: 'dev-v0.4.0-dev.2' };
const MAIN = { branch: 'main', from: '0.4.0-rc.1', next: '0.4.0-rc.2', tag: 'v0.4.0-rc.2' };

/** A clone on the line's branch of a bare origin, holding the scripts as this tree has them. */
function repository(line = DEV) {
  const top = mkdtempSync(join(tmpdir(), 'whole-suite-cli-'));
  made.push(top);
  git(top, 'init', '-q', '--bare', '-b', line.branch, 'origin.git');
  git(top, 'clone', '-q', 'origin.git', 'work');
  const work = join(top, 'work');
  git(work, 'config', 'user.email', 't@example.invalid');
  git(work, 'config', 'user.name', 't');
  git(work, 'checkout', '-q', '-b', line.branch);
  for (const rel of COPIED) {
    mkdirSync(dirname(join(work, rel)), { recursive: true });
    copyFileSync(join(ROOT, rel), join(work, rel));
  }
  for (const rel of VERSION_FILES) {
    mkdirSync(dirname(join(work, rel)), { recursive: true });
    writeFileSync(join(work, rel), `${JSON.stringify({ name: rel, version: line.from })}\n`);
  }
  writeFileSync(join(work, 'CHANGELOG.md'), '# Changelog\n');
  mkdirSync(join(work, 'changelog.d'));
  writeFileSync(join(work, 'changelog.d/a.fixed.md'), '**A thing works.** It did not.\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'base');
  git(work, 'push', '-q', 'origin', line.branch);
  const bin = join(top, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), STUB);
  chmodSync(join(bin, 'gh'), 0o755);
  writeFileSync(join(bin, 'forge-runner'), RUNNER_STUB);
  chmodSync(join(bin, 'forge-runner'), 0o755);
  return { top, work, bin, line, branch: line.branch };
}

/** The range report's plan (ISS-1649); every call it took, each with origin's head at that call. */
function withRange(repo, plan = {}) {
  const stub = join(repo.top, 'runner-plan.json');
  writeFileSync(stub, JSON.stringify({ branch: repo.branch, ...plan }));
  rmSync(`${stub}.log`, { force: true });
  const reports = () =>
    readFileSync(`${stub}.log`, { encoding: 'utf8', flag: 'a+' })
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .map(({ args, originHead }) => ({
        args,
        originHead,
        head: args[args.indexOf('--head') + 1],
      }));
  return { stub, reports };
}

function withStub(repo, plan) {
  const stub = join(repo.top, 'gh-plan.json');
  const log = join(repo.top, 'gh-log.jsonl');
  writeFileSync(stub, JSON.stringify(plan));
  rmSync(`${stub}.state`, { force: true });
  writeFileSync(log, '');
  const range = join(repo.top, 'runner-plan.json');
  if (!readFileSafe(range)) withRange(repo);
  const env = {
    PATH: `${repo.bin}:${dirname(process.execPath)}:${process.env.PATH}`,
    RUNNER_STUB: range,
    GH_STUB: stub,
    GH_STUB_LOG: log,
    GITHUB_REPOSITORY: 'acme/forge',
    CUT_SUITE_WAIT_MINUTES: '1',
    CUT_SUITE_POLL_SECONDS: '0',
  };
  const calls = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  return { env, calls };
}

const check = (name, status, conclusion, id = 1, runId = 900) => ({
  id,
  name,
  status,
  conclusion,
  app: { slug: 'github-actions' },
  html_url: `https://github.com/acme/forge/actions/runs/${runId}/job/${id}`,
});

function readFileSafe(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** A dev cut that pushes reports its range first, as a release run's procedure does (ISS-1649). */
const RANGE_ARGS = ['--range-run', 'run-1', '--project-id', 'proj-1'];

function cut(repo, env, ...extra) {
  const range = repo.line === DEV && !extra.includes('--no-push') ? RANGE_ARGS : [];
  return sh(
    repo.work,
    'bash',
    ['scripts/cut-release.sh', repo.line.next, '--headline', 'H', ...range, ...extra],
    env,
  );
}

const posts = (calls) => calls.filter((a) => a.includes('POST'));
const dispatches = (calls) => posts(calls).filter((a) => a.some((x) => x.endsWith('/dispatches')));
const reruns = (calls) =>
  posts(calls).filter((a) => a.some((x) => x.endsWith('/rerun-failed-jobs')));
const versionOf = (repo) =>
  JSON.parse(readFileSync(join(repo.work, 'package.json'), 'utf8')).version;
const originHead = (repo) => git(repo.top, '--git-dir=origin.git', 'rev-parse', repo.branch);
/** The commit the line's tag names on origin. */
const tagOnOrigin = (repo) =>
  git(repo.top, '--git-dir=origin.git', 'rev-parse', `${repo.line.tag}^{commit}`);
const inFlight = (id) => ({
  id,
  event: 'workflow_dispatch',
  status: 'in_progress',
  html_url: `https://github.com/acme/forge/actions/runs/${id}`,
});
/** What GitHub answers on `sha` while the whole suite runs there, then once it came back green. */
const runsThenGreen = (sha, runId = 902) => [
  { runs: { [sha]: [inFlight(runId)] } },
  { checkRuns: { [sha]: [check('whole-suite', 'completed', 'success', 8, runId)] } },
];
const redOnCore = (sha, runId = 901) => ({
  checkRuns: { [sha]: [check('whole-suite', 'completed', 'failure', 7, runId)] },
  jobs: {
    [runId]: [
      { name: 'core', conclusion: 'success' },
      { name: 'web', conclusion: 'failure' },
      { name: 'runner-platforms (windows-latest)', conclusion: 'skipped' },
      { name: 'merge-check', conclusion: 'skipped' },
      { name: 'whole-suite', conclusion: 'failure' },
    ],
  },
});
const redCancelled = (sha, runId = 903) => ({
  checkRuns: { [sha]: [check('whole-suite', 'completed', 'failure', 7, runId)] },
  jobs: {
    [runId]: [
      { name: 'core', conclusion: 'success' },
      { name: 'runner-platforms (macos-latest)', conclusion: 'cancelled' },
    ],
  },
});

/** A second clone of the same origin, from which a landing reaches dev while the cut waits. */
function lander(repo, file = 'landed.txt') {
  git(repo.top, 'clone', '-q', 'origin.git', 'other');
  const cwd = join(repo.top, 'other');
  git(cwd, 'config', 'user.email', 't@example.invalid');
  git(cwd, 'config', 'user.name', 't');
  return {
    cwd,
    file,
    branch: repo.branch,
    content: 'landed while the suite ran\n',
    subject: 'ISS-77: a landing',
  };
}

describe('cut-release.sh cuts only on a commit whose whole suite is green (RELEASE_SUITE_NOT_GREEN)', () => {
  it('no run on the commit: one whole-suite run is started, waited on, and the cut lands once it is green', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env, calls } = withStub(repo, { dispatched: runsThenGreen(head) });
    const r = cut(repo, env);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`Started the whole suite on main (its head is ${head.slice(0, 9)})`);
    expect(r.stdout).toContain(`whole suite green on ${head.slice(0, 9)}`);
    const sent = dispatches(calls());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual(
      expect.arrayContaining(['ref=main', 'inputs[base]=main', 'inputs[suite]=whole']),
    );
    expect(versionOf(repo)).toBe('0.4.0-rc.2');
    const release = git(repo.work, 'rev-parse', 'HEAD');
    expect(originHead(repo)).toBe(release);
    expect(git(repo.work, 'rev-parse', 'HEAD^')).toBe(head);
    // main tags the release commit and pushes the tag with it.
    expect(tagOnOrigin(repo)).toBe(release);
  });

  it('only a skipped whole-suite check on the commit (a run that was not a whole-suite run): read as none, so one is started', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env, calls } = withStub(repo, {
      checkRuns: { [head]: [check('whole-suite', 'completed', 'skipped', 3, 870)] },
      dispatched: runsThenGreen(head),
    });
    const r = cut(repo, env);
    expect(r.stderr).not.toContain('is red');
    expect(r.stdout).not.toContain('Reran');
    expect(r.status).toBe(0);
    expect(posts(calls())).toHaveLength(1);
    expect(dispatches(calls())).toHaveLength(1);
    expect(versionOf(repo)).toBe('0.4.0-rc.2');
  });

  it('a green whole-suite run on the parent does not count for the commit: one is started on the commit', () => {
    const repo = repository(MAIN);
    const parent = git(repo.work, 'rev-parse', 'HEAD');
    writeFileSync(join(repo.work, 'f.txt'), 'x\n');
    git(repo.work, 'add', '-A');
    git(repo.work, 'commit', '-q', '-m', 'ISS-5: after the green run');
    git(repo.work, 'push', '-q', 'origin', 'main');
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const green = { [parent]: [check('whole-suite', 'completed', 'success', 4, 880)] };
    const { env, calls } = withStub(repo, { checkRuns: green, dispatched: runsThenGreen(head) });
    const r = cut(repo, env);
    expect(r.status).toBe(0);
    expect(dispatches(calls())).toHaveLength(1);
    expect(r.stdout).toContain(`whole suite green on ${head.slice(0, 9)}`);
  });

  it('a run already in flight on the commit: waited on until green, and no second run is started', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env, calls } = withStub(repo, { before: runsThenGreen(head, 5) });
    const r = cut(repo, env);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(posts(calls())).toHaveLength(0);
    expect(versionOf(repo)).toBe('0.4.0-rc.2');
  });

  it('a run that does not finish within the wait: refused, naming --at so a later cut goes on waiting on it', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env, calls } = withStub(repo, runsThenGreen(head, 5)[0]);
    const r = cut(repo, { ...env, CUT_SUITE_WAIT_MINUTES: '0.002' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('RELEASE_SUITE_NOT_GREEN: a CI run is still running');
    expect(r.stderr).toContain('actions/runs/5');
    expect(r.stderr).toContain(`Cut again with --at ${head}`);
    expect(posts(calls())).toHaveLength(0);
    expect(versionOf(repo)).toBe('0.4.0-rc.1');
  });

  it('the run it started comes back red on a test: refused naming the failing jobs, nothing cut', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env, calls } = withStub(repo, {
      dispatched: [{ runs: { [head]: [inFlight(901)] } }, redOnCore(head)],
    });
    const r = cut(repo, env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('RELEASE_SUITE_NOT_GREEN: the whole suite is red');
    expect(r.stderr).toContain('web (failure), runner-platforms (windows-latest) (skipped)');
    expect(r.stderr).toContain('Land the fix');
    expect(r.stderr).not.toContain('whole-suite (failure)');
    expect(r.stderr).not.toContain('merge-check');
    expect(dispatches(calls())).toHaveLength(1);
    expect(reruns(calls())).toHaveLength(0);
    expect(versionOf(repo)).toBe('0.4.0-rc.1');
    expect(originHead(repo)).toBe(head);
  });

  it('a red run on the commit where a test failed: refused at once, nothing started or rerun', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env, calls } = withStub(repo, redOnCore(head));
    const r = cut(repo, env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Land the fix, then cut on the commit that carries it.');
    expect(posts(calls())).toHaveLength(0);
  });

  it('a red run where no job failed on its own steps (a cancelled leg): rerun once, not "land the fix", and the cut lands once green', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env, calls } = withStub(repo, {
      ...redCancelled(head),
      rerun: [{ runs: { [head]: [inFlight(903)] } }, ...runsThenGreen(head, 903).slice(1)],
    });
    const r = cut(repo, env);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Reran the jobs of run 903 that did not succeed.');
    expect(reruns(calls())).toHaveLength(1);
    expect(reruns(calls())[0]).toContain('repos/acme/forge/actions/runs/903/rerun-failed-jobs');
    expect(dispatches(calls())).toHaveLength(0);
    expect(versionOf(repo)).toBe('0.4.0-rc.2');
  });

  it('a rerun that is red the same way again: refused, saying a rerun settles it, and not rerun twice', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const again = redCancelled(head);
    again.checkRuns[head][0].id = 70;
    const { env, calls } = withStub(repo, { ...redCancelled(head), rerun: [again] });
    const r = cut(repo, env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      'no job failed on its own steps: runner-platforms (macos-latest) (cancelled)',
    );
    expect(r.stderr).not.toContain('Land the fix');
    expect(r.stderr).toContain('gh run rerun 903 --failed');
    expect(r.stderr).toContain('red the same way again');
    expect(reruns(calls())).toHaveLength(1);
  });

  it('GitHub cannot be read: refused, never read as no run and never as green', () => {
    const repo = repository(MAIN);
    const { env, calls } = withStub(repo, { unreadable: true });
    const r = cut(repo, env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Bad credentials');
    expect(posts(calls())).toHaveLength(0);
    expect(versionOf(repo)).toBe('0.4.0-rc.1');
  });

  it('a green whole-suite run on the commit: the cut proceeds at once', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env, calls } = withStub(repo, {
      checkRuns: { [head]: [check('whole-suite', 'completed', 'success', 8, 902)] },
    });
    const r = cut(repo, env);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`whole suite green on ${head.slice(0, 9)}`);
    expect(git(repo.work, 'log', '-1', '--format=%s')).toBe('Release v0.4.0-rc.2');
    expect(posts(calls())).toHaveLength(0);
  });
});

describe('a rehearsal (--no-push) starts nothing', () => {
  it('no run on the commit: refused, naming what a cut would start, and no run is started', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env, calls } = withStub(repo, { dispatched: runsThenGreen(head) });
    const r = cut(repo, env, '--no-push');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      `RELEASE_SUITE_NOT_GREEN: ${head.slice(0, 9)} has no whole-suite run`,
    );
    expect(r.stderr).toContain(
      'A rehearsal starts nothing. Start it with: gh workflow run ci.yml --ref main',
    );
    expect(posts(calls())).toHaveLength(0);
    expect(versionOf(repo)).toBe('0.4.0-rc.1');
  });

  it('a red run no job of which failed on its own steps: says rerun, and reruns nothing', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env, calls } = withStub(repo, redCancelled(head));
    const r = cut(repo, env, '--no-push');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('A rerun settles it, not a fix: gh run rerun 903 --failed');
    expect(posts(calls())).toHaveLength(0);
  });

  it('a green commit: the rehearsal cuts locally and pushes nothing', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env } = withStub(repo, {
      checkRuns: { [head]: [check('whole-suite', 'completed', 'success', 8, 902)] },
    });
    const r = cut(repo, env, '--no-push');
    expect(r.status).toBe(0);
    expect(versionOf(repo)).toBe('0.4.0-rc.2');
    expect(originHead(repo)).toBe(head);
  });
});

describe('a cut finishes on a branch that moves while its whole suite runs', () => {
  it('the release commit stays on the commit the suite passed and is merged onto the moved head, head first', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env } = withStub(repo, { dispatched: runsThenGreen(head), moveOrigin: lander(repo) });
    const r = cut(repo, env);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const tip = originHead(repo);
    const [first, second] = git(repo.work, 'rev-list', '--parents', '-n', '1', tip)
      .split(' ')
      .slice(1);
    expect(git(repo.work, 'log', '-1', '--format=%s', first)).toBe('ISS-77: a landing');
    expect(git(repo.work, 'log', '-1', '--format=%s', second)).toBe('Release v0.4.0-rc.2');
    expect(git(repo.work, 'rev-parse', `${second}^`)).toBe(head);
    expect(git(repo.work, 'log', '-1', '--format=%s', tip)).toBe(
      'Merge release v0.4.0-rc.2 into main',
    );
    expect(r.stdout).toContain('main landed 1 commit(s) past');
    // main's tag names the release commit, the one the suite passed, under the merge that ships.
    expect(tagOnOrigin(repo)).toBe(second);
  });

  it('--at goes on waiting on the run an earlier attempt started, after the head moved, and starts none', () => {
    const repo = repository(MAIN);
    const first = git(repo.work, 'rev-parse', 'HEAD');
    const other = lander(repo);
    git(other.cwd, 'pull', '-q', 'origin', 'main');
    writeFileSync(join(other.cwd, other.file), other.content);
    git(other.cwd, 'add', '-A');
    git(other.cwd, 'commit', '-q', '-m', other.subject);
    git(other.cwd, 'push', '-q', 'origin', 'main');
    git(repo.work, 'pull', '-q', 'origin', 'main');
    const { env, calls } = withStub(repo, { before: runsThenGreen(first, 6) });
    const r = cut(repo, env, '--at', first);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(posts(calls())).toHaveLength(0);
    const tip = originHead(repo);
    const second = git(repo.work, 'rev-parse', `${tip}^2`);
    expect(git(repo.work, 'rev-parse', `${second}^`)).toBe(first);
  });

  it('--at on a commit with no run that is no longer the head: refused, since a dispatch would test the head', () => {
    const repo = repository(MAIN);
    const first = git(repo.work, 'rev-parse', 'HEAD');
    writeFileSync(join(repo.work, 'g.txt'), 'g\n');
    git(repo.work, 'add', '-A');
    git(repo.work, 'commit', '-q', '-m', 'ISS-6: later');
    git(repo.work, 'push', '-q', 'origin', 'main');
    const { env, calls } = withStub(repo, {});
    const r = cut(repo, env, '--at', first);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`${first.slice(0, 9)} is no longer the head of main`);
    expect(posts(calls())).toHaveLength(0);
  });

  it('a landing between the merge and the push: the release is merged onto the moved head again and lands (ISS-1649)', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const other = lander(repo, 'late.txt');
    // The pre-push hook lands a commit on origin from another clone, as dev does at any moment, so
    // the cut's first push is no longer a fast-forward; on the second there is nothing new to land.
    const hook = join(repo.work, '.git/hooks/pre-push');
    writeFileSync(
      hook,
      [
        '#!/usr/bin/env bash',
        'unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE',
        `cd '${other.cwd}'`,
        'git pull -q origin main',
        "echo late > late.txt && git add -A && git commit -q -m 'ISS-78: a late landing'",
        'git push -q origin main',
        '',
      ].join('\n'),
    );
    chmodSync(hook, 0o755);
    const green = { checkRuns: { [head]: [check('whole-suite', 'completed', 'success', 8, 902)] } };
    const { env } = withStub(repo, green);
    const r = cut(repo, env);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('main moved past');
    const tip = originHead(repo);
    expect(git(repo.work, 'log', '-1', '--format=%s', `${tip}^1`)).toBe('ISS-78: a late landing');
    expect(git(repo.work, 'rev-parse', `${tip}^2^`)).toBe(head);
    expect(tagOnOrigin(repo)).toBe(git(repo.work, 'rev-parse', `${tip}^2`));
  });

  it('a branch that keeps moving past every push: refused by name after the last attempt, nothing pushed', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const other = lander(repo, 'late.txt');
    const hook = join(repo.work, '.git/hooks/pre-push');
    writeFileSync(
      hook,
      [
        '#!/usr/bin/env bash',
        'unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE',
        `cd '${other.cwd}'`,
        'git pull -q origin main',
        "date +%s%N >> late.txt && git add -A && git commit -q -m 'ISS-78: one more landing'",
        'git push -q origin main',
        '',
      ].join('\n'),
    );
    chmodSync(hook, 0o755);
    const green = { checkRuns: { [head]: [check('whole-suite', 'completed', 'success', 8, 902)] } };
    const { env } = withStub(repo, green);
    const r = cut(repo, { ...env, CUT_PUSH_ATTEMPTS: '2' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('origin/main did not take the release');
    expect(r.stderr).toContain('Nothing was pushed');
    expect(r.stderr).toContain(`Cut again with --at ${head}`);
    expect(git(repo.work, 'rev-parse', 'main')).toBe(head);
    expect(git(repo.top, '--git-dir=origin.git', 'tag', '--list')).toBe('');
  });
});

/** The `## [version]` section of the record at `rev` on origin, up to the next released one. */
function sectionAt(repo, rev, version = repo.line.next) {
  const record = git(repo.top, '--git-dir=origin.git', 'show', `${rev}:CHANGELOG.md`);
  const at = record.indexOf(`## [${version}]`);
  if (at === -1) return null;
  const next = record.indexOf('\n## [', at + 1);
  return record.slice(at, next === -1 ? undefined : next);
}
/** Every path under changelog.d/ the commit `rev` on origin still carries. */
const fragmentsAt = (repo, rev) =>
  git(repo.top, '--git-dir=origin.git', 'ls-tree', '-r', '--name-only', rev, '--', 'changelog.d/')
    .split('\n')
    .filter(Boolean);

/** A cut whose suite runs while `files` land on dev from another clone (ISS-578). */
function cutWhileLanding(files) {
  const repo = repository(MAIN);
  const head = git(repo.work, 'rev-parse', 'HEAD');
  const move = { ...lander(repo), files };
  const { env } = withStub(repo, { dispatched: runsThenGreen(head), moveOrigin: move });
  return { repo, head, r: cut(repo, env) };
}

describe('the commit a cut ships has every fragment it carries folded into its version (ISS-578, REQ-71 BC-5)', () => {
  it('no move: the release commit folds the fragments it carries and is what ships', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env } = withStub(repo, { dispatched: runsThenGreen(head) });
    const r = cut(repo, env);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const tip = originHead(repo);
    expect(git(repo.work, 'rev-parse', `${tip}^`)).toBe(head);
    expect(sectionAt(repo, tip)).toContain('### Fixed\n\n- **A thing works.** It did not.');
    expect(fragmentsAt(repo, tip)).toEqual([]);
    expect(r.stdout).toContain('1 fragment(s) written into [0.4.0-rc.2]');
  });

  it('c1: a fragment landed while the suite ran is folded into this version by the merge that ships, not left for the next', () => {
    const { repo, r } = cutWhileLanding({
      'changelog.d/b.added.md': '**B is new.** Landed late.\n',
    });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const tip = originHead(repo);
    expect(git(repo.work, 'log', '-1', '--format=%s', tip)).toBe(
      'Merge release v0.4.0-rc.2 into main',
    );
    const section = sectionAt(repo, tip);
    expect(section).toContain('### Added\n\n- **B is new.** Landed late.');
    expect(section).toContain('### Fixed\n\n- **A thing works.** It did not.');
    expect(fragmentsAt(repo, tip)).toEqual([]);
    expect(r.stdout).toContain('2 fragment(s) written into [0.4.0-rc.2]');
  });

  it('c1 boundary: two fragments landed in two sections are both folded under their own headings', () => {
    const { repo, r } = cutWhileLanding({
      'changelog.d/b.added.md': '**B is new.** Landed late.\n',
      'changelog.d/c.fixed.md': '**C is fixed.** Also late.\n',
    });
    expect(r.status).toBe(0);
    const tip = originHead(repo);
    const section = sectionAt(repo, tip);
    expect(section).toContain('### Added\n\n- **B is new.** Landed late.');
    expect(section).toContain(
      '### Fixed\n\n- **A thing works.** It did not.\n- **C is fixed.** Also late.',
    );
    expect(fragmentsAt(repo, tip)).toEqual([]);
  });

  it('c3: a fragment edited after the cut folded it ships under the version it was folded into, with its edited text', () => {
    const { repo, r } = cutWhileLanding({ 'changelog.d/a.fixed.md': '**A thing works.** Now.\n' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const tip = originHead(repo);
    const section = sectionAt(repo, tip);
    expect(section).toContain('- **A thing works.** Now.');
    expect(section).not.toContain('It did not.');
    expect(fragmentsAt(repo, tip)).toEqual([]);
  });

  it('c3 boundary: a folded fragment deleted while the suite ran is not listed by the commit that ships', () => {
    const { repo, r } = cutWhileLanding({
      'changelog.d/a.fixed.md': null,
      'changelog.d/b.added.md': '**B is new.** Landed late.\n',
    });
    expect(r.status).toBe(0);
    const tip = originHead(repo);
    const section = sectionAt(repo, tip);
    expect(section).toContain('- **B is new.** Landed late.');
    expect(section).not.toContain('A thing works');
    expect(fragmentsAt(repo, tip)).toEqual([]);
  });

  it('c2: fragments landed while the suite ran that cannot be folded: RELEASE_FRAGMENT_UNFOLDED names each, nothing pushed', () => {
    const { repo, r } = cutWhileLanding({
      'changelog.d/b.fixed.md': 'no bold lead\n',
      'changelog.d/c.nosuch.md': '**C.** Wrong section.\n',
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('RELEASE_FRAGMENT_UNFOLDED');
    expect(r.stderr).toContain('changelog.d/b.fixed.md does not open with a bold lead');
    expect(r.stderr).toContain('changelog.d/c.nosuch.md names section `nosuch`');
    expect(r.stderr).toContain('Nothing was pushed.');
    expect(git(repo.work, 'log', '-1', '--format=%s', originHead(repo))).toBe('ISS-77: a landing');
    expect(git(repo.work, 'status', '--porcelain')).toBe('');
  });

  it('c2: a commit about to ship that still carries a fragment the fold did not take: RELEASE_FRAGMENT_UNFOLDED names it, nothing pushed', () => {
    const { repo, r } = cutWhileLanding({
      'changelog.d/iss-9/b.fixed.md': '**B is fixed.** In a folder.\n',
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('RELEASE_FRAGMENT_UNFOLDED');
    expect(r.stderr).toContain('changelog.d/iss-9/b.fixed.md');
    expect(r.stderr).toContain('Nothing was pushed.');
    expect(git(repo.work, 'log', '-1', '--format=%s', originHead(repo))).toBe('ISS-77: a landing');
  });

  it('c2 with no move: a fragment the release commit did not fold refuses the cut by name, nothing pushed', () => {
    const repo = repository(MAIN);
    mkdirSync(join(repo.work, 'changelog.d/iss-9'));
    writeFileSync(
      join(repo.work, 'changelog.d/iss-9/b.fixed.md'),
      '**B is fixed.** In a folder.\n',
    );
    git(repo.work, 'add', '-A');
    git(repo.work, 'commit', '-q', '-m', 'ISS-9: a fragment in a folder');
    git(repo.work, 'push', '-q', 'origin', 'main');
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env } = withStub(repo, { dispatched: runsThenGreen(head) });
    const r = cut(repo, env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('RELEASE_FRAGMENT_UNFOLDED');
    expect(r.stderr).toContain('changelog.d/iss-9/b.fixed.md');
    expect(originHead(repo)).toBe(head);
  });
});

describe('a dev cut is a snapshot of what was served, not a gate (owner, 2026-10-29)', () => {
  it('no whole-suite run on the commit: the cut reads and starts none, folds, and lands at once', () => {
    const repo = repository(DEV);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env, calls } = withStub(repo, { dispatched: runsThenGreen(head) });
    const r = cut(repo, env);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('dev snapshot: no whole-suite run is read or started');
    expect(calls()).toEqual([]);
    expect(versionOf(repo)).toBe('0.4.0-dev.2');
    const release = originHead(repo);
    expect(git(repo.work, 'log', '-1', '--format=%s', release)).toBe('Release dev-v0.4.0-dev.2');
    expect(git(repo.work, 'rev-parse', `${release}^`)).toBe(head);
    expect(sectionAt(repo, release)).toContain('### Fixed\n\n- **A thing works.** It did not.');
    expect(fragmentsAt(repo, release)).toEqual([]);
    // the tag stays the dispatcher's, cut once forge-dev serves the commit (docs/adr/0002)
    expect(r.stdout).toContain('The push deploys forge-dev (.github/workflows/deploy-dev.yml)');
    expect(r.stdout).toContain(`git tag dev-v0.4.0-dev.2 ${release} && git push`);
    expect(git(repo.top, '--git-dir=origin.git', 'tag', '--list')).toBe('');
  });

  it('a red whole-suite run on the commit does not stop it: the nightly suite and its bisect own that red', () => {
    const repo = repository(DEV);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env, calls } = withStub(repo, redOnCore(head));
    const r = cut(repo, env);
    expect(r.status).toBe(0);
    expect(r.stderr).not.toContain('RELEASE_SUITE_NOT_GREEN');
    expect(calls()).toEqual([]);
    expect(versionOf(repo)).toBe('0.4.0-dev.2');
  });

  it('GitHub unreadable does not stop it either, since it reads nothing there', () => {
    const repo = repository(DEV);
    const { env } = withStub(repo, { unreadable: true });
    const r = cut(repo, env, '--no-push');
    expect(r.status).toBe(0);
    expect(versionOf(repo)).toBe('0.4.0-dev.2');
    expect(r.stdout).toContain('NOT pushed');
  });

  it('a main cut on the same red commit is still refused RELEASE_SUITE_NOT_GREEN', () => {
    const repo = repository(MAIN);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env } = withStub(repo, redOnCore(head));
    const r = cut(repo, env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('RELEASE_SUITE_NOT_GREEN: the whole suite is red');
    expect(versionOf(repo)).toBe('0.4.0-rc.1');
  });
});

/** The commit the dev line's version files name on origin at `rev`. */
const originVersion = (repo, rev) =>
  JSON.parse(git(repo.top, '--git-dir=origin.git', 'show', `${rev}:package.json`)).version;

describe('a dev cut reports its range before it pushes, and a refused range pushes nothing (ISS-1649)', () => {
  it('c3: a refused range leaves no commit on dev and no version bump, naming the refusal', () => {
    const repo = repository(DEV);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env } = withStub(repo, {});
    const { reports } = withRange(repo, {
      refuse:
        'POST /api/projects/proj-1/release-batches/run-1/range answered 409 Conflict: RELEASE_RANGE_OUTSIDE_ROSTER ISS-144 (landed at a939c3f)',
    });
    const r = cut(repo, env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('RELEASE_RANGE_OUTSIDE_ROSTER ISS-144 (landed at a939c3f)');
    expect(r.stderr).toContain('Nothing was pushed');
    expect(originHead(repo)).toBe(head);
    expect(originVersion(repo, head)).toBe('0.4.0-dev.1');
    expect(versionOf(repo)).toBe('0.4.0-dev.1');
    const [asked] = reports();
    expect(asked.args).toEqual(
      expect.arrayContaining(['release', 'range', ...RANGE_ARGS.slice(2)]),
    );
    expect(asked.args).toEqual(expect.arrayContaining(['--run', 'run-1']));
    expect(git(repo.work, 'log', '-1', '--format=%s', asked.head)).toBe('Release dev-v0.4.0-dev.2');
  });

  it('c3: a taken range is reported on the release commit while dev still stands where it was, then pushed', () => {
    const repo = repository(DEV);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env } = withStub(repo, {});
    const { reports } = withRange(repo);
    const r = cut(repo, env);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const [asked, ...more] = reports();
    expect(more).toEqual([]);
    expect(asked.originHead).toBe(head);
    expect(originHead(repo)).toBe(asked.head);
    expect(originVersion(repo, asked.head)).toBe('0.4.0-dev.2');
  });

  it('c3: a dev cut that would push with no range to report is refused before anything moves', () => {
    const repo = repository(DEV);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env } = withStub(repo, {});
    const r = sh(repo.work, 'bash', ['scripts/cut-release.sh', DEV.next, '--headline', 'H'], env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('RELEASE_RANGE_UNCHECKED');
    expect(versionOf(repo)).toBe('0.4.0-dev.1');
    expect(originHead(repo)).toBe(head);
    expect(git(repo.work, 'status', '--porcelain')).toBe('');
  });

  it('c2: a landing after the range was reported is merged in, reported again at the new head, and the cut lands', () => {
    const repo = repository(DEV);
    const head = git(repo.work, 'rev-parse', 'HEAD');
    const { env } = withStub(repo, {});
    const { reports } = withRange(repo, { landOn: 1, move: lander(repo) });
    const r = cut(repo, env);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const [first, second, ...more] = reports();
    expect(more).toEqual([]);
    expect(first.originHead).toBe(head);
    expect(git(repo.work, 'log', '-1', '--format=%s', first.head)).toBe('Release dev-v0.4.0-dev.2');
    const tip = originHead(repo);
    expect(second.head).toBe(tip);
    expect(git(repo.work, 'log', '-1', '--format=%s', `${tip}^1`)).toBe('ISS-77: a landing');
    expect(git(repo.work, 'rev-parse', `${tip}^2`)).toBe(first.head);
    expect(originVersion(repo, tip)).toBe('0.4.0-dev.2');
    expect(r.stdout).toContain('dev moved past');
  });
});

/** dev with the release `0.4.0-dev.1` cut, pushed and, where `tagged`, tagged on origin. */
function devAfterRelease(tagged) {
  const repo = repository(DEV);
  writeFileSync(
    join(repo.work, 'CHANGELOG.md'),
    '# Changelog\n\n## [0.4.0-dev.1] - 2026-12-06\n\nOld\n\n### Added\n\n- **Old thing.** From the refused cut.\n',
  );
  git(repo.work, 'add', '-A');
  git(repo.work, 'commit', '-q', '-m', 'Release dev-v0.4.0-dev.1');
  git(repo.work, 'push', '-q', 'origin', 'dev');
  if (tagged) {
    git(repo.work, 'tag', 'dev-v0.4.0-dev.1');
    git(repo.work, 'push', '-q', 'origin', 'dev-v0.4.0-dev.1');
  }
  return repo;
}

describe('a version a refused cut left on dev untagged is taken by the next cut (ISS-1649)', () => {
  it('c4: the next cut folds the untagged version into its own, so no version on dev reads released with no tag', () => {
    const repo = devAfterRelease(false);
    const { env } = withStub(repo, {});
    const r = cut(repo, env);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const tip = originHead(repo);
    const record = git(repo.top, '--git-dir=origin.git', 'show', `${tip}:CHANGELOG.md`);
    expect(record).not.toContain('## [0.4.0-dev.1]');
    const section = sectionAt(repo, tip);
    expect(section).toContain('### Added\n\n- **Old thing.** From the refused cut.');
    expect(section).toContain('### Fixed\n\n- **A thing works.** It did not.');
    expect(r.stdout).toContain('takes 0.4.0-dev.1');
  });

  it('c4 boundary: a tagged version stays its own release', () => {
    const repo = devAfterRelease(true);
    const { env } = withStub(repo, {});
    const r = cut(repo, env);
    expect(r.status).toBe(0);
    const tip = originHead(repo);
    expect(sectionAt(repo, tip, '0.4.0-dev.1')).toContain('- **Old thing.** From the refused cut.');
    expect(sectionAt(repo, tip)).not.toContain('Old thing');
    expect(r.stdout).not.toContain('takes 0.4.0-dev.1');
  });
});

describe('step 1a reads the newest version heading without a pipe that can take SIGPIPE (ISS-1654)', () => {
  it('a CHANGELOG with more than 4 KiB of version headings: the cut gets past step 1a and lands', () => {
    const repo = repository();
    const headings = Array.from(
      { length: 400 },
      (_, n) =>
        `## [1.0.${400 - n}-a-long-prerelease-name-to-pass-a-pipe-block] - 2026-01-01\n\n- **Old.** Old.\n`,
    );
    writeFileSync(join(repo.work, 'CHANGELOG.md'), `# Changelog\n\n${headings.join('\n')}`);
    git(repo.work, 'add', '-A');
    git(repo.work, 'commit', '-q', '-m', 'many headings');
    git(repo.work, 'push', '-q', 'origin', 'dev');
    const { env } = withStub(repo, {});
    const r = cut(repo, env);
    expect(r.status).not.toBe(141);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });
});

describe('a red whole-suite run names the merge that broke it', () => {
  /** base ← merge of iss-1 ← merge of iss-2 ← merge of iss-3, each `--no-ff`, newest last. */
  function landings(repo, numbers = [1, 2, 3]) {
    const shas = [git(repo.work, 'rev-parse', 'HEAD')];
    for (const n of numbers) {
      git(repo.work, 'checkout', '-q', '-b', `iss-${n}`);
      writeFileSync(join(repo.work, `f${n}.txt`), `${n}\n`);
      git(repo.work, 'add', '-A');
      git(repo.work, 'commit', '-q', '-m', `change ${n}`);
      git(repo.work, 'checkout', '-q', 'dev');
      git(
        repo.work,
        'merge',
        '-q',
        '--no-ff',
        `iss-${n}`,
        '-m',
        `Merge branch 'iss-${n}' into dev`,
      );
      shas.push(git(repo.work, 'rev-parse', 'HEAD'));
    }
    return shas;
  }

  const failedRun = {
    903: [
      { name: 'core', conclusion: 'failure' },
      { name: 'web', conclusion: 'success' },
    ],
  };

  it('the planted breaking merge is named with its issue, past a merge recorded green', () => {
    const repo = repository();
    const [base, m1, m2, m3] = landings(repo);
    const { env } = withStub(repo, {
      checkRuns: {
        [base]: [check('whole-suite', 'completed', 'success', 1)],
        [m1]: [check('core', 'completed', 'success', 2)],
        [m2]: [check('core', 'completed', 'failure', 3)],
      },
      jobs: failedRun,
    });
    const r = sh(
      repo.work,
      process.execPath,
      ['scripts/whole-suite.mjs', 'bisect', '--commit', m3, '--run', '903'],
      env,
    );
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`The whole suite went red on ${m3.slice(0, 9)}: core (failure).`);
    expect(r.stdout).toContain(`Last green whole-suite run: ${base.slice(0, 9)}.`);
    expect(r.stdout).toContain(
      `The merge that broke it: ${m2.slice(0, 9)} Merge branch 'iss-2' into dev (ISS-2).`,
    );
  });

  it('no record between the last green run and the red one: the range is named, every merge in it', () => {
    const repo = repository();
    const [base, m1, m2, m3] = landings(repo);
    const { env } = withStub(repo, {
      checkRuns: { [base]: [check('whole-suite', 'completed', 'success', 1)] },
      jobs: failedRun,
    });
    const r = sh(
      repo.work,
      process.execPath,
      ['scripts/whole-suite.mjs', 'bisect', '--commit', m3, '--run', '903'],
      env,
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('No single merge is named');
    for (const [sha, n] of [
      [m1, 1],
      [m2, 2],
      [m3, 3],
    ]) {
      expect(r.stdout).toContain(
        `- ${sha.slice(0, 9)} Merge branch 'iss-${n}' into dev (ISS-${n})`,
      );
    }
    expect(r.stdout).not.toContain(`- ${base.slice(0, 9)}`);
  });

  // The independent judge's plant (comment 9da9b859): four landings, ISS-901 green, ISS-902 core
  // recorded success, ISS-903 no record, ISS-904 red. The answer is the range ISS-903..ISS-904,
  // and the skipped whole-suite check that any run which is not a whole-suite run leaves on
  // ISS-902 records nothing about a test, so it must not move the answer.
  for (const withSkipped of [false, true]) {
    it(`a range stays the range${withSkipped ? ', a skipped whole-suite check on a passed merge notwithstanding' : ''}`, () => {
      const repo = repository();
      const [, m901, m902, m903, m904] = landings(repo, [901, 902, 903, 904]);
      const onM902 = [check('core', 'completed', 'success', 21, 8002)];
      if (withSkipped) onM902.push(check('whole-suite', 'completed', 'skipped', 22, 8002));
      const { env } = withStub(repo, {
        checkRuns: {
          [m901]: [check('whole-suite', 'completed', 'success', 11, 8001)],
          [m902]: onM902,
        },
        jobs: { 8004: [{ name: 'core', conclusion: 'failure' }] },
      });
      const r = sh(
        repo.work,
        process.execPath,
        ['scripts/whole-suite.mjs', 'bisect', '--commit', m904, '--run', '8004'],
        env,
      );
      expect(r.status).toBe(0);
      expect(r.stdout).toContain(`Last green whole-suite run: ${m901.slice(0, 9)}.`);
      expect(r.stdout).toContain('No single merge is named');
      expect(r.stdout).toContain(`- ${m903.slice(0, 9)} Merge branch 'iss-903' into dev (ISS-903)`);
      expect(r.stdout).toContain(`- ${m904.slice(0, 9)} Merge branch 'iss-904' into dev (ISS-904)`);
      expect(r.stdout).not.toContain('ISS-902');
    });
  }

  it('a red run no job of which failed on its own steps names no merge, and says rerun', () => {
    const repo = repository();
    const [base, , , m3] = landings(repo);
    const { env } = withStub(repo, {
      checkRuns: { [base]: [check('whole-suite', 'completed', 'success', 1)] },
      jobs: { 904: [{ name: 'runner-platforms (macos-latest)', conclusion: 'cancelled' }] },
    });
    const r = sh(
      repo.work,
      process.execPath,
      ['scripts/whole-suite.mjs', 'bisect', '--commit', m3, '--run', '904'],
      env,
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('runner-platforms (macos-latest) (cancelled)');
    expect(r.stdout).toContain('No job failed on its own steps, so no merge is named');
    expect(r.stdout).toContain('gh run rerun 904 --failed');
    expect(r.stdout).not.toContain('The merge that broke it');
  });
});

/**
 * dev as it stood around 00176acd7, abridged, with the records GitHub holds on each commit (read
 * 2026-10-10 with `gh api repos/SidCorp-co/forge/commits/<sha>/check-runs`). Landed in this order:
 *
 *   base (176fbddaa, green) ─ p1 (1660931c8) ─ tunnel (46c6934c6, merge-check red) ─ web (dd16bbfe7,
 *   whole suite red on Windows) ─ home (8ba9b17e3, merge-check red) ─ core (6599553c8, merges the
 *   previews-core branch, which broke the Windows leg) ─ sync (0f5c17610, merges origin/dev, whose
 *   head fix (6885f4552) is green and fixed web's Windows red) ─ drafts (b38f83899) ─ stale
 *   (b8b710fa7) ─ red (00176acd7, merges origin/dev holding the release merge rel (0e697e0dc)).
 */
function devAround00176acd7(repo) {
  const at = {};
  const head = () => git(repo.work, 'rev-parse', 'HEAD');
  const commit = (file, subject) => {
    writeFileSync(join(repo.work, file), `${subject}\n`);
    git(repo.work, 'add', '-A');
    git(repo.work, 'commit', '-q', '-m', subject);
    return head();
  };
  const branchOff = (name, from, file, subject) => {
    git(repo.work, 'checkout', '-q', '-b', name, from);
    const sha = commit(file, subject);
    git(repo.work, 'checkout', '-q', 'dev');
    return sha;
  };
  const merge = (theirs, subject) => {
    git(repo.work, 'merge', '-q', '--no-ff', theirs, '-m', subject);
    return head();
  };
  at.base = head();
  at.p1 = commit(
    'p1.txt',
    "fix(gates): verify's not-run-here header says ci-passed gates main, merge-check gates dev (ISS-472)",
  );
  branchOff('preview-tunnel', at.p1, 'tunnel.txt', 'feat(previews): a run dev server is seen live');
  at.tunnel = merge('preview-tunnel', "Merge branch 'origin/preview-tunnel' into dev");
  branchOff(
    'preview-web',
    at.tunnel,
    'web.txt',
    'fix(web): previews reach no higher module (ISS-491)',
  );
  at.web = merge('preview-web', "Merge branch 'origin/preview-web' into dev");
  at.home = commit('home.txt', 'fix(web): project-home is its own feature module');
  at.breaking = branchOff(
    'previews-core',
    at.home,
    'checkout.rs',
    'feat(previews): a feedback item or an idea opens as a live preview (REQ-41, ISS-495)',
  );
  at.core = merge('previews-core', "Merge branch 'origin/previews-core' into dev");
  git(repo.work, 'checkout', '-q', '-b', 'origin-dev', at.home);
  commit('fix1.txt', "fix: the whole suite's last three reds on 30885b1b1 (ISS-491, ISS-495)");
  at.fix = commit(
    'fix2.txt',
    'test(web): the English-only copy test reads a core sentence (ISS-495)',
  );
  git(repo.work, 'checkout', '-q', 'dev');
  at.sync = merge('origin-dev', "Merge remote-tracking branch 'origin/dev' into dev");
  branchOff(
    'drafts-act',
    at.home,
    'drafts.txt',
    'feat(core): a stale draft acts by itself (ISS-495)',
  );
  at.drafts = merge('drafts-act', "Merge branch 'origin/drafts-act' into dev");
  at.stale = commit('stale.txt', 'fix(core): the stale-draft act reads an ended issue');
  git(repo.work, 'checkout', '-q', '-b', 'release', at.fix);
  at.release = commit('package.json', 'Release dev-v0.4.0-dev.218');
  git(repo.work, 'checkout', '-q', '-b', 'origin-dev-2', at.sync);
  at.rel = merge('release', 'Merge release dev-v0.4.0-dev.218 into dev');
  git(repo.work, 'checkout', '-q', 'dev');
  at.red = merge('origin-dev-2', "Merge remote-tracking branch 'origin/dev' into dev");
  return at;
}

/** A push run on dev: merge-check only, every other job and the whole-suite check skipped. */
const pushRun = (runId, mergeCheck) => [
  check('merge-check', 'completed', mergeCheck, runId * 10 + 1, runId),
  check('whole-suite', 'completed', 'skipped', runId * 10 + 2, runId),
  check('runner-platforms', 'completed', 'skipped', runId * 10 + 3, runId),
  check('core', 'completed', 'skipped', runId * 10 + 4, runId),
];

/** A whole-suite run: each named job with its conclusion, merge-check skipped by design. */
const wholeRun = (runId, verdict, jobs) => [
  ...Object.entries(jobs).map(([name, c], i) => check(name, 'completed', c, runId * 10 + i, runId)),
  check('merge-check', 'completed', 'skipped', runId * 10 + 8, runId),
  check('whole-suite', 'completed', verdict, runId * 10 + 9, runId),
];

const allGreen = {
  core: 'success',
  web: 'success',
  'core-integration': 'success',
  'runner-platforms (windows-latest)': 'success',
  'runner-platforms (macos-latest)': 'success',
};

/** What GitHub recorded on each commit of `devAround00176acd7`, by run, as it did on dev. */
function recordsOnDev(at) {
  return {
    [at.base]: wholeRun(3789267, 'success', allGreen),
    [at.p1]: pushRun(3789349, 'success'),
    [at.tunnel]: pushRun(3793115, 'failure'),
    [at.web]: wholeRun(3793910, 'failure', {
      ...allGreen,
      core: 'failure',
      web: 'failure',
      'core-integration': 'failure',
      'runner-platforms (windows-latest)': 'failure',
      'runner-platforms (macos-latest)': 'failure',
    }),
    [at.home]: pushRun(3794485, 'failure'),
    [at.fix]: wholeRun(3794652, 'success', allGreen),
    [at.sync]: pushRun(3794659, 'success'),
    [at.rel]: pushRun(3794887, 'success'),
    [at.red]: wholeRun(3794987, 'failure', {
      ...allGreen,
      'runner-platforms (windows-latest)': 'failure',
    }),
  };
}

/** The jobs of a red whole-suite run, as GitHub lists them, merge-check skipped by design. */
const runJobs = (failed) =>
  [
    'changes',
    'install-check',
    'core',
    'web',
    'runner',
    'core-integration',
    'runner-platforms (windows-latest)',
    'runner-platforms (macos-latest)',
    'docs',
    'images',
    'whole-tree',
  ]
    .map((name) => ({ name, conclusion: failed.includes(name) ? 'failure' : 'success' }))
    .concat([
      { name: 'nightly-fanout', conclusion: 'skipped' },
      { name: 'merge-check', conclusion: 'skipped' },
      { name: 'ci-passed', conclusion: 'success' },
      { name: 'whole-suite', conclusion: 'failure' },
    ]);

describe("the bisect on dev's own shape (runs 37949879909 and 37939100373)", () => {
  const bisectOn = (repo, env, commit, runId) =>
    sh(
      repo.work,
      process.execPath,
      ['scripts/whole-suite.mjs', 'bisect', '--commit', commit, '--run', String(runId)],
      env,
    );
  const rangeOf = (stdout) =>
    stdout
      .split('\n')
      .filter((l) => l.startsWith('- '))
      .map((l) => l.slice(2, 11));

  it('run 37949879909: the last green is the one reached through a merge of origin/dev, and the range holds the breaking merge', () => {
    const repo = repository();
    const at = devAround00176acd7(repo);
    const { env } = withStub(repo, {
      checkRuns: recordsOnDev(at),
      jobs: { 37949879909: runJobs(['runner-platforms (windows-latest)']) },
    });
    const r = bisectOn(repo, env, at.red, 37949879909);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(
      `The whole suite went red on ${at.red.slice(0, 9)}: runner-platforms (windows-latest) (failure).`,
    );
    expect(r.stdout).toContain(`Last green whole-suite run: ${at.fix.slice(0, 9)}.`);
    const range = rangeOf(r.stdout);
    expect(range).toEqual(
      [at.core, at.sync, at.drafts, at.stale, at.red].map((s) => s.slice(0, 9)),
    );
    expect(r.stdout).toContain(
      `- ${at.core.slice(0, 9)} Merge branch 'origin/previews-core' into dev (ISS-495)`,
    );
    expect(range).not.toContain(at.web.slice(0, 9));
    expect(range).not.toContain(at.tunnel.slice(0, 9));
  });

  it('run 37939100373: a merge-check skipped in the red run is not bisected, so a merge-check failure on an earlier landing does not end the range', () => {
    const repo = repository();
    const at = devAround00176acd7(repo);
    const failed = [
      'core',
      'web',
      'runner',
      'core-integration',
      'runner-platforms (windows-latest)',
      'runner-platforms (macos-latest)',
    ];
    const { env } = withStub(repo, {
      checkRuns: recordsOnDev(at),
      jobs: { 37939100373: runJobs(failed) },
    });
    const r = bisectOn(repo, env, at.web, 37939100373);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('merge-check (skipped)');
    expect(r.stdout).toContain(`Last green whole-suite run: ${at.base.slice(0, 9)}.`);
    expect(rangeOf(r.stdout)).toEqual([at.p1, at.tunnel, at.web].map((s) => s.slice(0, 9)));
  });
});

describe('a scheduled run starts the whole suite on every other gated branch', () => {
  it('run on main, it dispatches suite: whole onto dev and nothing onto main', () => {
    const repo = repository();
    const { env, calls } = withStub(repo, {});
    const r = sh(
      repo.work,
      process.execPath,
      ['scripts/whole-suite.mjs', 'fanout', '--ran-on', 'main'],
      env,
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('started the whole suite on dev');
    const sent = dispatches(calls());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual(
      expect.arrayContaining(['ref=dev', 'inputs[base]=dev', 'inputs[suite]=whole']),
    );
  });

  it('a dispatch GitHub refuses fails the job, naming the branch', () => {
    const repo = repository();
    const { env } = withStub(repo, { dispatchFails: true });
    const r = sh(
      repo.work,
      process.execPath,
      ['scripts/whole-suite.mjs', 'fanout', '--ran-on', 'main'],
      env,
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('could not start the whole suite on dev');
  });
});

describe("the aggregate step's shell, as ci.yml writes it", () => {
  const step = 'Require every job of the whole suite to have succeeded';
  const shell = (() => {
    const at = CI.indexOf(`- name: ${step}`);
    const body = CI.slice(at).split('\n');
    const run = body.findIndex((l) => /^\s+run: \|\s*$/.test(l));
    const indent = /^(\s*)/.exec(body[run + 1])[1].length;
    const lines = [];
    for (const l of body.slice(run + 1)) {
      if (l.trim() !== '' && /^(\s*)/.exec(l)[1].length < indent) break;
      lines.push(l.slice(indent));
    }
    return lines.join('\n');
  })();

  const runWith = (results) => {
    const text = shell.replace(
      /\$\{\{ needs\.([\w-]+)\.result \}\}/g,
      (_, j) => results[j] ?? 'success',
    );
    return spawnSync('bash', ['-c', text], { encoding: 'utf8' });
  };

  it('every job succeeded: green', () => {
    const r = runWith({});
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('whole suite green');
  });

  it('a skipped job is red here, naming it, where ci-passed would have passed it', () => {
    const r = runWith({ web: 'skipped' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("whole suite: job 'web' did not succeed (result=skipped)");
  });

  it('a failed and a cancelled job are both named', () => {
    const r = runWith({ core: 'failure', 'runner-platforms': 'cancelled' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('whole suite red: core runner-platforms');
  });

  it('the loop asserts every job the aggregate needs', () => {
    const asserted = [...shell.matchAll(/"([\w-]+):\$\{\{ needs\.([\w-]+)\.result \}\}"/g)];
    expect(asserted.every(([, label, need]) => label === need)).toBe(true);
    const needs = AGGREGATE_NEEDS.exec(CI)[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    expect(asserted.map((m) => m[1]).sort()).toEqual(needs.sort());
  });
});

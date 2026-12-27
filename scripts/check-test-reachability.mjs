#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { gitOut, ROOT } from './lib/gate.mjs';
import { absentPrerequisites, remedyLines } from './lib/prerequisite.mjs';
import {
  CONFIG_RE,
  isSuiteSkip,
  judge,
  SKIPS_PATH,
  TEST_FILE_RE,
} from './lib/test-reachability.mjs';

const git = (args) => gitOut(args)?.split('\n').filter(Boolean) ?? null;

/**
 * Ask one vitest project which files it would collect.
 *
 * Returns repo-relative paths — empty for a project that holds no tests yet, which is an answer —
 * or `null` when the runner could not answer. An empty answer hides nothing: a tracked test file no
 * project collects is still reported unreachable below.
 */
function collect(configRel) {
  const cwd = resolve(ROOT, dirname(configRel));
  const r = spawnSync(
    'pnpm',
    ['exec', 'vitest', 'list', '--filesOnly', '--config', configRel.split('/').pop()],
    { cwd, encoding: 'utf8', timeout: 300_000 },
  );
  if (r.status !== 0) return null;
  const files = r.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => TEST_FILE_RE.test(l))
    .map((l) => relative(ROOT, resolve(cwd, l)));
  return files;
}

function readSkips() {
  const p = join(ROOT, SKIPS_PATH);
  if (!existsSync(p)) return {};
  try {
    const doc = JSON.parse(readFileSync(p, 'utf8'));
    return doc.declared ?? {};
  } catch {
    return null;
  }
}

const tracked = git(['ls-files']);
if (!tracked) {
  console.error('test-reachability: could not list tracked files — not a git repository?');
  process.exit(2);
}

const testFiles = tracked.filter((f) => TEST_FILE_RE.test(f));
const vanished = testFiles.filter((f) => !existsSync(join(ROOT, f)));
if (vanished.length > 0) {
  console.error(
    `test-reachability: could not run — ${vanished.length} test file(s) are in the git index but not on disk: ${vanished.join(', ')}. Stage the deletion (git add -A <path>) and run again.`,
  );
  process.exit(2);
}
const configs = tracked.filter((f) => CONFIG_RE.test(f));

if (configs.length === 0) {
  console.error('test-reachability: found no vitest config — nothing could collect anything');
  process.exit(2);
}

const missingDeps = absentPrerequisites(ROOT, ['deps']);
if (missingDeps.length > 0) {
  console.error(`test-reachability: could not run — ${remedyLines(missingDeps)[0]}`);
  process.exit(2);
}

const collectedPerRunner = Object.fromEntries(configs.map((cfg) => [cfg, collect(cfg)]));
const declaredSkips = readSkips();
const unreadable = [];
const skipHits = testFiles.filter((f) => {
  let src;
  try {
    src = readFileSync(join(ROOT, f), 'utf8');
  } catch {
    unreadable.push(f);
    return false;
  }
  return src.split('\n').some(isSuiteSkip);
});

const verdict = judge({ testFiles, collectedPerRunner, declaredSkips, skipHits, unreadable });
if (verdict.code === 2) {
  console.error(`test-reachability: ${verdict.reason} — cannot judge coverage`);
  process.exit(2);
}
const { unreachable, undeclaredSkips, unselectable } = verdict;

if (verdict.code === 0) {
  const declared = Object.keys(declaredSkips).length;
  const note = declared > 0 ? `, ${declared} declared skip(s)` : '';
  console.log(
    `test-reachability: ${testFiles.length} tracked test file(s), all collected by ${configs.length} runner(s)${note}`,
  );
  process.exit(0);
}

if (unreachable.length > 0) {
  console.error(`\ntest-reachability: ${unreachable.length} test file(s) no runner collects:\n`);
  for (const f of unreachable) console.error(`  ${f}`);
  console.error(
    '\nA file no runner collects produces no output, so it reads as a suite that passes.',
  );
  console.error("Delete it, or bring it into a vitest config's include list.");
}

if (unselectable.length > 0) {
  console.error(
    `\ntest-reachability: ${unselectable.length} test file(s) the merge check cannot select (TEST_NOT_SELECTABLE):\n`,
  );
  for (const f of unselectable) console.error(`  ${f}`);
  console.error(
    '\nAdd a collection to scripts/lib/direct-tests.mjs:VITEST_COLLECTIONS whose config collects the file, or a change to it passes without it.',
  );
}

if (undeclaredSkips.length > 0) {
  console.error(`\ntest-reachability: ${undeclaredSkips.length} file(s) skip a whole suite:\n`);
  for (const f of undeclaredSkips) console.error(`  ${f}`);
  console.error(`\nA skipped describe reports as a passing file. Declare it in ${SKIPS_PATH}:`);
  console.error('  { "declared": { "<path>": "<why it cannot run here>" } }');
  console.error('and the reason is the point — "waiting on X" is how the last one rotted.');
}

process.exit(1);

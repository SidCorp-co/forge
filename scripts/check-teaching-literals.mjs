#!/usr/bin/env node
// Knowledge axis (REQ-140 BC-1, BC-2; ISS-2026): what teaches an agent lives in knowledge or config a
// conversation or a daily review changes with no core release, so core source holds no teaching
// literal beyond the ones `.forge/teaching-literals.json` still names. The rule is
// scripts/lib/teaching-literals.mjs; the declared homes, the size floor and the context budget are
// `.forge/conformance.json` `checkers["teaching-literals"]`. This reads the tree, prints and exits.
//
//   (no flag)  judge the tree against the baseline
//   --lower    cut every baseline entry to what is held (never adds one, never raises one)
//   --seed     write the first baseline; refused while a baseline exists
//
// Exit 0 clean · 1 a new or grown teaching literal, or a baseline entry gone stale · 2 could not run.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readManifest } from './lib/checker-config.mjs';
import { dieAs, gitOut, ROOT } from './lib/gate.mjs';
import { judge, lowered, seeded, teachingLiteralsOf } from './lib/teaching-literals.mjs';

const die = dieAs('teaching-literals');
const { manifest, error } = readManifest(ROOT);
if (error) die(error);
const cfg = manifest?.checkers?.['teaching-literals'];
if (!cfg) die('.forge/conformance.json declares no checkers["teaching-literals"] block');
for (const key of ['scan', 'skip', 'teachingPaths', 'teachingNames', 'baseline']) {
  if (cfg[key] === undefined) die(`checkers["teaching-literals"].${key} is not declared`);
}
if (!Number.isInteger(cfg.minChars) || cfg.minChars < 1)
  die('checkers["teaching-literals"].minChars is not a positive integer');
if (!Number.isInteger(cfg.fileBudgetBytes) || cfg.fileBudgetBytes < 1)
  die('checkers["teaching-literals"].fileBudgetBytes is not a positive integer');
const rule = {
  minChars: cfg.minChars,
  teachingPaths: new RegExp(cfg.teachingPaths),
  teachingNames: new RegExp(cfg.teachingNames, 'i'),
};
const skip = new RegExp(cfg.skip);

const listed = gitOut(['ls-files', '-z', '--', ...cfg.scan]);
if (listed === null) die('git ls-files failed');
const files = listed
  .split('\0')
  .filter((p) => /\.ts$/.test(p) && !/\.d\.ts$/.test(p) && !skip.test(p));
if (files.length === 0) die(`no file under ${cfg.scan.join(', ')}: nothing was read`);

const held = {};
for (const path of files) {
  const found = teachingLiteralsOf(path, readFileSync(join(ROOT, path), 'utf8'), rule);
  if (found) held[path] = found;
}

const baselinePath = join(ROOT, cfg.baseline);
const flag = process.argv[2];
if (flag !== undefined && flag !== '--lower' && flag !== '--seed')
  die('usage: check-teaching-literals.mjs [--lower|--seed]');

const write = (value) => writeFileSync(baselinePath, `${JSON.stringify(value, null, 2)}\n`);
if (flag === '--seed') {
  if (existsSync(baselinePath)) die(`${cfg.baseline} exists: --seed writes the first one only`);
  write({ files: seeded(held) });
  console.log(`teaching-literals: seeded ${Object.keys(held).length} file(s)`);
  process.exit(0);
}

let baseline;
try {
  baseline = JSON.parse(readFileSync(baselinePath, 'utf8')).files;
} catch (err) {
  die(`${cfg.baseline} could not be read (${err.message}): run --seed once`);
}
if (!baseline || typeof baseline !== 'object') die(`${cfg.baseline} has no \`files\` map`);

if (flag === '--lower') {
  const next = lowered(held, baseline);
  write({ files: next });
  console.log(
    `teaching-literals: lowered the baseline to ${Object.keys(next).length} file(s), ` +
      `${Object.values(next).reduce((n, v) => n + v.bytes, 0)} bytes`,
  );
  process.exit(0);
}

const bytes = Object.values(held).reduce((n, v) => n + v.bytes, 0);
const over = Object.entries(held)
  .filter(([, v]) => v.bytes > cfg.fileBudgetBytes)
  .sort((a, b) => b[1].bytes - a[1].bytes);
console.log(
  `teaching-literals: ${files.length} file(s) read · ${Object.keys(held).length} hold teaching, ${bytes} bytes · ` +
    `${over.length} over the ${cfg.fileBudgetBytes}-byte session budget, each at its baseline`,
);
for (const [path, v] of over) console.log(`  over budget: ${path} ${v.bytes} bytes`);

const faults = judge(held, baseline);
if (faults.length > 0) {
  for (const f of faults) console.error(`teaching-literals: ${f.rule}: ${f.say}`);
  console.error(
    `teaching-literals: ${faults.length} fault(s). Core holds mechanism and safety bars only; ` +
      'a baseline entry is lowered by moving text out, never raised.',
  );
  process.exit(1);
}

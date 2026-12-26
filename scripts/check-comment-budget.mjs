#!/usr/bin/env node
// Form axis (REQ-140 BC-5, ISS-2029): a code file carries at most 2% comment lines; scripts/README.md says how.
// Usage: [--lower | --freeze | --worklist]. Exit 0 clean, 1 a file over, grown or a stale entry, 2 could not run.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readManifest } from './lib/checker-config.mjs';
import {
  allowedComments,
  isGenerated,
  judgeBudget,
  languageOf,
  measureComments,
} from './lib/comment-budget.mjs';
import { dieAs, gitOut, ROOT } from './lib/gate.mjs';

const die = dieAs('comment-budget');
const MODES = ['--lower', '--freeze', '--worklist'];
const args = process.argv.slice(2);
const bad = args.filter((a) => !MODES.includes(a));
if (bad.length > 0 || args.length > 1)
  die(`usage: check-comment-budget.mjs [${MODES.join(' | ')}]`);
const mode = args[0] ?? null;

const { manifest, error } = readManifest(ROOT);
if (error) die(error);
const cfg = manifest?.checkers?.['comment-budget'];
if (!cfg) die('.forge/conformance.json declares no checkers["comment-budget"] block');
const { percent, minLines, exts, shebangDirs, baseline: baselinePath } = cfg;
if (!(typeof percent === 'number' && percent > 0 && percent <= 100))
  die('checkers["comment-budget"].percent is not a number in (0, 100]');
if (!Number.isInteger(minLines) || minLines < 1)
  die('checkers["comment-budget"].minLines is not a positive integer');
if (!Array.isArray(exts) || exts.length === 0 || exts.some((e) => !/^\.[a-z]+$/.test(e)))
  die('checkers["comment-budget"].exts must list file extensions such as ".ts"');
if (
  !Array.isArray(shebangDirs) ||
  shebangDirs.some((d) => typeof d !== 'string' || !d.endsWith('/'))
)
  die('checkers["comment-budget"].shebangDirs must list directories such as "scripts/"');
if (typeof baselinePath !== 'string' || baselinePath === '')
  die('checkers["comment-budget"].baseline names no file');
const absBaseline = join(ROOT, baselinePath);

const listed = gitOut(['ls-files', '-z']);
if (listed === null) die('git ls-files failed');
const extensionless = (p) => shebangDirs.some((d) => p.startsWith(d)) && !/\.[^/]*$/.test(p);
const paths = listed
  .split('\0')
  .filter((p) => p !== '' && (exts.some((e) => p.endsWith(e)) || extensionless(p)));
if (paths.length === 0)
  die(`no tracked file ends in ${exts.join(' ')}, so nothing would be measured`);

const files = [];
const generated = [];
for (const path of paths) {
  let text;
  try {
    text = readFileSync(join(ROOT, path), 'utf8');
  } catch {
    continue;
  }
  const lang = languageOf(path, text);
  if (lang === null) continue;
  if (isGenerated(path, text)) {
    generated.push(path);
    continue;
  }
  const { total, comment } = measureComments(text, lang);
  files.push({ path, total, comment });
}

function readBaseline() {
  let doc;
  try {
    doc = JSON.parse(readFileSync(absBaseline, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    return die(`${baselinePath} could not be read: ${err.message}`);
  }
  const frozen = doc?.files;
  if (!frozen || typeof frozen !== 'object' || Array.isArray(frozen))
    die(`${baselinePath} holds no "files" object of path -> comment lines`);
  for (const [p, n] of Object.entries(frozen))
    if (!Number.isInteger(n) || n < 0)
      die(`${baselinePath}: ${p} is ${JSON.stringify(n)}, not a count`);
  return doc;
}

const doc = readBaseline();
const baseline = doc?.files ?? {};
const verdict = judgeBudget({ files, baseline, percent, minLines });
const pct = (f) => `${((100 * f.comment) / f.total).toFixed(1)}%`;

function write(next) {
  const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : 1)));
  const head = Object.fromEntries(Object.entries(doc ?? {}).filter(([k]) => k !== 'files'));
  writeFileSync(absBaseline, `${JSON.stringify({ ...head, files: sorted }, null, 2)}\n`);
}

if (mode === '--freeze') {
  if (doc) die(`${baselinePath} exists: a baseline is frozen once; --lower only lowers it`);
  const next = {};
  for (const f of files)
    if (f.total >= minLines && f.comment > allowedComments(f.total, percent))
      next[f.path] = f.comment;
  write(next);
  console.log(
    `comment-budget: froze ${Object.keys(next).length} file(s) over ${percent}% in ${baselinePath}`,
  );
  process.exit(0);
}

if (mode === '--lower') {
  if (!doc) die(`${baselinePath} does not exist: --freeze writes the first one`);
  if (verdict.over.length > 0 || verdict.grew.length > 0)
    die(
      'a file is over its budget or past its frozen number: fix it, --lower never raises an entry',
    );
  const next = { ...baseline };
  for (const s of verdict.stale) delete next[s.path];
  for (const f of files)
    if (next[f.path] !== undefined && f.comment < next[f.path]) next[f.path] = f.comment;
  write(next);
  console.log(
    `comment-budget: ${Object.keys(baseline).length} -> ${Object.keys(next).length} frozen file(s)`,
  );
  process.exit(0);
}

if (mode === '--worklist') {
  const rows = files
    .filter((f) => f.total >= minLines && f.comment > allowedComments(f.total, percent))
    .map((f) => ({ ...f, excess: f.comment - allowedComments(f.total, percent) }))
    .sort((a, b) => b.excess - a.excess);
  for (const f of rows.slice(0, 60))
    console.log(`${String(f.excess).padStart(5)} over  ${pct(f).padStart(6)}  ${f.path}`);
  console.log(
    `comment-budget worklist: ${rows.length} file(s) over ${percent}%, ${rows.reduce((s, f) => s + f.excess, 0)} comment line(s) to remove`,
  );
  process.exit(0);
}

const faults = verdict.over.length + verdict.grew.length + verdict.stale.length;
if (faults > 0) {
  if (verdict.over.length > 0) {
    console.error(
      `comment-budget: ${verdict.over.length} file(s) carry more than ${percent}% comment lines and no baseline entry freezes them:\n`,
    );
    for (const f of verdict.over.slice(0, 40))
      console.error(
        `  ${f.path} — ${f.comment} comment line(s) of ${f.total} (${pct(f)}), at most ${f.allowed}`,
      );
    if (verdict.over.length > 40) console.error(`  … and ${verdict.over.length - 40} more`);
    console.error(
      `\nA comment line is a non-blank line carrying prose comment text. Remove the comment the code makes\n` +
        `unneeded, rename until the code says it, or keep the one line that states a why the code cannot.\n` +
        `Directives (lint and type suppressions, @direct-test-of, @gate-input, a licence header) are not counted.\n` +
        `Never add the file to ${baselinePath}: it only falls.`,
    );
  }
  if (verdict.grew.length > 0) {
    console.error(
      `\ncomment-budget: ${verdict.grew.length} frozen file(s) carry more comment lines than they froze:\n`,
    );
    for (const f of verdict.grew)
      console.error(
        `  ${f.path} — ${f.comment} now, ${f.frozen} frozen (${pct(f)} of ${f.total} lines)`,
      );
  }
  if (verdict.stale.length > 0) {
    console.error(
      `\ncomment-budget: ${verdict.stale.length} baseline entry(ies) cover nothing; delete each (\`node scripts/check-comment-budget.mjs --lower\`):\n`,
    );
    for (const s of verdict.stale.slice(0, 40)) console.error(`  ${s.path} — ${s.why}`);
  }
  console.error(`\ncomment-budget: ${files.length} file(s) read, ${faults} fault(s)`);
  process.exit(1);
}

console.log(
  `comment-budget: ${files.length} file(s) read, ${verdict.onBaseline} over ${percent}% on the baseline, ${generated.length} generated left to their generator`,
);

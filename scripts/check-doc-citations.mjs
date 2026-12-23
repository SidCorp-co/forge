#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { checkerConfig } from './lib/checker-config.mjs';
import {
  identifiersIn,
  judgeIdentifiers,
  namesMigrationsHold,
  wordsOf,
} from './lib/doc-identifiers.mjs';
import { dieAs, globToRegExp, ROOT } from './lib/gate.mjs';
import { judgeVision, principlesOf, visionCitationsIn } from './lib/vision-citations.mjs';

const die = dieAs('check-doc-citations');

const MANIFESTS = ['package.json', 'Cargo.toml'];
const MARKER = /<!--\s*doc-citation:\s*unchecked\s+(.*?)\s*\u2014\s*(\S.*?)\s*-->/;
const MARKER_REACH = 3;
/** The document whose bold principle names every `VISION: <name>` citation is read against. */
const VISION = 'docs/VISION.md';
const DEFAULTS = {
  skipDocs: [],
  identifierSkipDocs: [],
  pathExts: [
    'ts',
    'tsx',
    'mjs',
    'cjs',
    'js',
    'jsx',
    'json',
    'md',
    'rs',
    'sql',
    'toml',
    'yaml',
    'yml',
    'sh',
    'css',
    'txt',
  ],
  sourceExts: ['ts', 'tsx', 'mjs', 'cjs', 'js', 'jsx', 'rs', 'sql'],
  skipPrefixes: ['dist/', 'node_modules/', '.next/', 'coverage/', 'target/', '.turbo/'],
};
const MIGRATIONS = 'packages/core/drizzle/migrations/';

/**
 * The document's home: the nearest ancestor holding a package manifest, or the
 * repository root where there is none. A citation is resolved inside its home and
 * nowhere else, so deleting the file a document cites cannot be concealed by a
 * namesake in another package — and cannot be concealed by the cited directory
 * disappearing either, because the boundary is the manifest rather than the thing
 * being looked for.
 */
export function homeOf(rel, manifestDirs) {
  let dir = posix.dirname(rel);
  while (dir !== '.' && dir !== '/') {
    if (manifestDirs.has(dir)) return dir;
    dir = posix.dirname(dir);
  }
  return '';
}

const strip = (text) =>
  text
    .replace(/^ {0,3}(```|~~~)[\s\S]*?^ {0,3}\1[^\n]*$/gm, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/^ {4,}\S[^\n]*$/gm, (m) => m.replace(/[^\n]/g, ' '));

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/**
 * Every inline-code span in one document that reads as a claim about a file.
 * A token needs either a directory separator or a source-file extension: a bare
 * `README.md` names no one file and a bare word names nothing at all.
 */
export function citationsIn(rel, source, cfg = DEFAULTS) {
  const pathExt = new RegExp(`\\.(${cfg.pathExts.join('|')})$`);
  const sourceExt = new RegExp(`\\.(${cfg.sourceExts.join('|')})$`);
  // An excusal names the tokens it excuses, and excuses nothing else. A window alone
  // would reach every citation in the same paragraph: the migration README's marker sat
  // three lines above a live `meta/_journal.json`, and would have hidden its deletion
  // under a reason written about something else entirely.
  const excused = new Set();
  const excusedNames = new Set();
  const markerFaults = [];
  source.split('\n').forEach((line, i) => {
    const marked = line.match(MARKER);
    if (!marked) return;
    const named = [...marked[1].matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
    if (named.length === 0) {
      markerFaults.push({
        rel,
        line: i + 1,
        why: 'names no citation in backticks between `unchecked` and the em-dash, so it excuses nothing',
      });
      return;
    }
    for (const token of named) {
      excusedNames.add(token);
      for (let l = i + 1; l <= i + 1 + MARKER_REACH; l++) excused.add(`${l}\u0000${token}`);
    }
  });
  const text = strip(source);
  const out = [];
  for (const hit of text.matchAll(/`([^`\n]+)`/g)) {
    const token = hit[1].trim();
    if (/\s/.test(token)) continue;
    if (/:\/\//.test(token) || token.startsWith('http') || token.startsWith('/')) continue;
    if (/[*<>{}$\\]/.test(token) || token.includes('...') || token.startsWith('@')) continue;
    const numbered = token.match(/^(.+?):(\d+)$/);
    const anchored = token.match(/^(.+?):([A-Za-z_$][\w$.]*)$/);
    const target = numbered?.[1] ?? anchored?.[1] ?? token;
    if (!pathExt.test(target) && !target.endsWith('/')) continue;
    if (!target.includes('/') && !sourceExt.test(target)) continue;
    // A bare extension — `.ts`, `.sql` — names the KIND of a file and no file at all.
    if (/^\.[A-Za-z0-9]+$/.test(target.split('/').pop())) continue;
    if (cfg.skipPrefixes.some((p) => target.startsWith(p))) continue;
    out.push({
      rel,
      line: lineOf(text, hit.index),
      token,
      target,
      symbol: numbered ? null : (anchored?.[2] ?? null),
      numbered: Boolean(numbered),
      excused: excused.has(`${lineOf(text, hit.index)}\u0000${token}`),
    });
  }
  out.markerFaults = markerFaults;
  out.excusedNames = excusedNames;
  out.identifiers = identifiersIn(rel, text);
  return out;
}

/** A document-relative citation, written from the repository root; anything else unchanged. */
export function originOf(citation) {
  return /^\.{1,2}\//.test(citation.target)
    ? posix.normalize(posix.join(posix.dirname(citation.rel), citation.target))
    : citation.target;
}

/**
 * Where a citation points. Two scopes and no third: the document's own directory, and the
 * package it sits in. A root-written path resolves there or nowhere; nothing falls back to
 * the whole tree, and none of this reads whether the target is present — a resolution that
 * widens when a file disappears cannot report the disappearance. More than one match is
 * ambiguous rather than resolved.
 *
 * ONE RESIDUAL, priced on ISS-1112 with the condition that ends it: a document in a scope
 * citing a root file whose name is also taken in that scope — `scripts/README.md` naming a
 * root `x.mjs` while `scripts/x.mjs` exists too. The exact match wins while
 * the root file exists and returns before any scoped candidate, so deleting it hands the
 * citation to the namesake and the pair is never seen as two answers. Closing it needs a
 * root notation and a rewrite of every rooted citation. It needs one name taken twice, at
 * the root and in the citing document's scope, which this repository does not do today.
 */
export function resolveCitation(citation, home, world) {
  const isDir = citation.target.endsWith('/');
  const target = originOf(citation);
  const bare = isDir ? target.replace(/\/+$/, '') : target;
  const pool = isDir ? world.dirs : world.files;
  if (pool.includes(bare)) return [bare];
  if (/^\.{1,2}\//.test(citation.target)) return [];
  const scopes = [...new Set([posix.dirname(citation.rel), home])].filter(
    (s) => s !== '' && s !== '.',
  );
  return pool.filter((p) => p.endsWith(`/${bare}`) && scopes.some((s) => p.startsWith(`${s}/`)));
}

/**
 * The three findings that fail and the two that only report, over one scan.
 * Nothing is dropped in silence: a path git keeps out of the tree by design and a
 * citation matching more than one file are each printed, because an exclusion
 * nobody sees is indistinguishable from a rule nobody wrote.
 */
export function judge(citations, world) {
  const markerFaults = [...(citations.markerFaults ?? [])];
  const dead = [];
  const numbered = [];
  const badAnchor = [];
  const ambiguous = [];
  const unverifiable = [];
  const drift = [];
  for (const c of citations) {
    if (c.excused) continue;
    if (c.numbered) {
      numbered.push(c);
      continue;
    }
    const home = homeOf(c.rel, world.manifestDirs);
    const hits = resolveCitation(c, home, world);
    if (hits.length === 0) {
      // The ignore question is asked about the path the citation RESOLVES to, not the
      // text it was written as: `./generated/client.ts` under an ignored package
      // directory is unverifiable, and asking git about the raw token would call it dead.
      (world.ignored(originOf(c)) ? unverifiable : dead).push({ ...c, home });
      continue;
    }
    if (hits.length > 1) {
      ambiguous.push({ ...c, hits });
      continue;
    }
    if (c.symbol !== null && !world.contains(hits[0], c.symbol.split('.').pop())) {
      badAnchor.push({ ...c, at: hits[0] });
      continue;
    }
    // A DIRECTORY citation claims the directory is there, and a directory changes
    // whenever anything inside it does — so dating one against the document would put
    // 26 of this repo's 81 worklist entries on a claim that never went stale.
    if (world.shallow === true || c.target.endsWith('/')) continue;
    const moved = world.changedAt(hits[0]);
    const wrote = world.changedAt(c.rel);
    if (moved > wrote && moved > 0 && wrote > 0) drift.push({ ...c, at: hits[0] });
  }
  return { dead, numbered, badAnchor, ambiguous, unverifiable, drift, markerFaults };
}

const at = (c) => `${c.rel}:${c.line}`;

let changes = null;
function lastChanges() {
  if (changes) return changes;
  changes = new Map();
  const log = execFileSync('git', ['log', '--format=%x01%ct', '--name-only', '--no-renames'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
  });
  let time = 0;
  for (const line of log.split('\n')) {
    if (line.startsWith('\u0001')) time = Number(line.slice(1));
    else if (line && !changes.has(line)) changes.set(line, time);
  }
  return changes;
}

function namesHeld(files) {
  const read = (p) => readFileSync(join(ROOT, p), 'utf8');
  const code = files.filter(
    (p) => !/\.(md|html|png|svg|ico|woff2?|lock)$/.test(p) && !p.startsWith(MIGRATIONS),
  );
  const migrations = files.filter((p) => p.startsWith(MIGRATIONS) && p.endsWith('.sql')).sort();
  if (migrations.length === 0)
    die(`no migration under ${MIGRATIONS}, so no name one holds is known`);
  const words = wordsOf(code.map(read));
  const made = namesMigrationsHold(migrations.map(read));
  return (name) => words.has(name) || made.has(name);
}

function world(cfg) {
  // Tracked AND present. `git ls-files` reads the index, so a file deleted in the
  // working tree and not yet staged is still listed there — and a citation of it would
  // read live on the very run whose job is to notice it went.
  const files = execFileSync('git', ['ls-files'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .trim()
    .split('\n')
    .filter(Boolean)
    .filter((p) => existsSync(join(ROOT, p)));
  if (files.length === 0)
    die('`git ls-files` listed nothing, so every citation below would read dead');
  const dirs = new Set();
  const manifestDirs = new Set();
  for (const p of files) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
    if (MANIFESTS.includes(parts.at(-1))) manifestDirs.add(parts.slice(0, -1).join('/'));
  }
  const body = new Map();
  const shallow =
    execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
      cwd: ROOT,
      encoding: 'utf8',
    }).trim() === 'true';
  return {
    files,
    shallow,
    dirs: [...dirs],
    manifestDirs,
    ignored: (p) => {
      try {
        execFileSync('git', ['check-ignore', '-q', '--', p], { cwd: ROOT, stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    },
    contains: (p, symbol) => {
      if (!body.has(p))
        body.set(p, existsSync(join(ROOT, p)) ? readFileSync(join(ROOT, p), 'utf8') : '');
      return new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(body.get(p));
    },
    changedAt: (p) => lastChanges().get(p) ?? 0,
    cfg,
  };
}

function reportSilences({ ambiguous, unverifiable }) {
  if (unverifiable.length > 0) {
    console.log(
      `check-doc-citations: ${unverifiable.length} citation(s) name a path git keeps out of the tree,\n` +
        'so nothing here can say whether they are true. Printed rather than dropped:',
    );
    for (const c of unverifiable) console.log(`  ${at(c)} — ${c.token}`);
  }
  if (ambiguous.length > 0) {
    console.log(
      `check-doc-citations: ${ambiguous.length} citation(s) match more than one file inside their own\n` +
        'package, so which one is meant is a guess and none of them was measured:',
    );
    for (const c of ambiguous) console.log(`  ${at(c)} — ${c.token} matches ${c.hits.length}`);
  }
}

function reportDrift(drift, listAll, shallow) {
  if (shallow) {
    console.log(
      '\ncheck-doc-citations: this checkout is shallow, so every file dates from the same\n' +
        'commit and no document can be older than what it cites. The worklist was NOT measured —\n' +
        'said here rather than reported as zero, which reads exactly like a clean tree.',
    );
    return;
  }
  if (drift.length === 0) return;
  const byDoc = new Map();
  for (const c of drift) byDoc.set(c.rel, (byDoc.get(c.rel) ?? 0) + 1);
  console.log(
    `\ncheck-doc-citations: ${drift.length} citation(s) across ${byDoc.size} document(s) name a file\n` +
      'that was changed after the document was. Each is a worklist entry — still true, edited or\n' +
      'deleted — and not a build failure, because a live citation may simply still be right:',
  );
  if (listAll) for (const c of drift) console.log(`  ${at(c)} — ${c.token} -> ${c.at}`);
  else
    for (const [doc, n] of [...byDoc].sort((a, b) => b[1] - a[1])) console.log(`  ${doc} — ${n}`);
  if (!listAll) console.log('  (--drift lists each one)');
}

function reportVision({ unknown, byNumber }, names) {
  if (unknown.length + byNumber.length === 0) return;
  console.error(
    `check-doc-citations: ${unknown.length} VISION citation(s) name a principle ${VISION} does not ` +
      `carry, ${byNumber.length} cite one by number:\n`,
  );
  for (const c of unknown) console.error(`  ${at(c)} — ${c.token} is not a principle in ${VISION}`);
  for (const c of byNumber) {
    console.error(
      `  ${at(c)} — ${c.token} cites by number, which ${VISION} forbids: the numbers are reading order and move`,
    );
  }
  console.error(
    `\nThe principles ${VISION} carries, by the bold name that is each one's identifier:\n` +
      `  ${names.join(', ')}\n` +
      'Cite one as `VISION: <name>`. A principle renamed there is renamed at every citation in the\n' +
      'same change; a principle removed there takes the sentences that leaned on it with it.',
  );
}

function reportFaults({ dead, numbered, badAnchor, markerFaults }) {
  if (dead.length + numbered.length + badAnchor.length + markerFaults.length === 0) return;
  console.error(
    `check-doc-citations: ${dead.length} citation(s) name a file that is not there, ` +
      `${numbered.length} cite a line number, ${badAnchor.length} name a symbol its file does not hold, ` +
      `${markerFaults.length} excusal(s) excuse nothing:\n`,
  );
  for (const f of markerFaults) console.error(`  ${f.rel}:${f.line} — ${f.why}`);
  for (const c of dead) {
    console.error(`  ${at(c)} — ${c.token} is not in ${c.home === '' ? 'the tree' : c.home}`);
  }
  for (const c of numbered) console.error(`  ${at(c)} — ${c.token} cites a line number`);
  for (const c of badAnchor)
    console.error(`  ${at(c)} — ${c.token} — ${c.at} does not hold ${c.symbol}`);
  console.error(
    '\nA document that names a file makes a claim a machine can check, and a claim nothing checks\n' +
      'goes false in silence: 93 documents in this repo had to be deleted rather than corrected\n' +
      'before anything measured this. Correct the citation, or delete the sentence that carries it.\n' +
      'A line number is stale the moment anything above it moves, which is why CLAUDE.md forbids\n' +
      'one and this refuses it: cite the identifier or the file.ts:symbol anchor instead.\n\n' +
      'A token that is not a claim about this repository — a path inside a dependency, a filename\n' +
      'template, a stack frame quoted from a log — says so where it is written, in a comment within\n' +
      `${MARKER_REACH} lines above it. It NAMES what it excuses, so a live citation in the same\n` +
      'paragraph is still measured:\n\n' +
      '  <!-- doc-citation: unchecked `one/token` `another` — why these are not claims about this tree -->',
  );
}

function reportGone(gone) {
  if (gone.length === 0) return;
  console.error(
    `check-doc-citations: ${gone.length} identifier(s) a document names are held by nothing in the tree:\n`,
  );
  for (const i of gone) console.error(`  ${at(i)} — ${i.token}: no code holds ${i.name}`);
  console.error(
    '\nA name the code no longer holds is a document describing what was deleted. Correct the\n' +
      'sentence, or delete it. A name that is not a claim about this tree (a library\u2019s own symbol, a\n' +
      'name the text itself says is gone) is excused by the same marker, for the whole document:\n\n' +
      '  <!-- doc-citation: unchecked `aName` — why it is no claim about this tree -->\n',
  );
}

function main() {
  const args = process.argv.slice(2);
  if (!args.includes('--all')) {
    die('the only mode is --all — a staged subset reports clean on a tree that is not');
  }
  const cfg = checkerConfig(ROOT, 'doc-citations', DEFAULTS, die);
  const w = world(cfg);
  const globs = (list) => list.map((d) => globToRegExp(typeof d === 'string' ? d : d.glob));
  const skip = globs(cfg.skipDocs ?? []);
  const skipNames = globs(cfg.identifierSkipDocs ?? []);
  const docs = w.files
    .filter((p) => p.endsWith('.md'))
    .filter((p) => !skip.some((re) => re.test(p)));
  if (docs.length === 0) die('no documents left to scan — every tracked .md is excluded');

  const perDoc = docs.map((rel) => citationsIn(rel, readFileSync(join(ROOT, rel), 'utf8'), cfg));
  const citations = perDoc.flat();
  citations.markerFaults = perDoc.flatMap((one) => one.markerFaults);
  const verdict = judge(citations, w);
  const identifiers = perDoc.flatMap((one, i) =>
    skipNames.some((re) => re.test(docs[i])) ? [] : one.identifiers,
  );
  const excusedBy = new Map(docs.map((rel, i) => [rel, perDoc[i].excusedNames]));
  const gone = judgeIdentifiers(identifiers, namesHeld(w.files), (rel, token) =>
    excusedBy.get(rel).has(token),
  );

  // A principle is cited from code comments as much as from documents, so this scan reads every
  // tracked text file, not only the `.md` ones — under the same exclusions, and never VISION
  // itself, which defines the names and quotes a citation by number as the form it forbids.
  const read = principlesOf(
    existsSync(join(ROOT, VISION)) ? readFileSync(join(ROOT, VISION), 'utf8') : '',
  );
  if (read.error) die(`${VISION} ${read.error}, so no \`VISION: <name>\` citation can be checked`);
  const textExt = new RegExp(`\\.(${cfg.pathExts.join('|')})$`);
  const cited = w.files
    .filter((p) => p !== VISION && textExt.test(p))
    .filter((p) => !cfg.skipPrefixes.some((pre) => p.startsWith(pre) || p.includes(`/${pre}`)))
    .filter((p) => !skip.some((re) => re.test(p)))
    .flatMap((rel) => visionCitationsIn(rel, readFileSync(join(ROOT, rel), 'utf8')));
  const vision = judgeVision(cited, read.names);

  reportSilences(verdict);
  reportDrift(verdict.drift, args.includes('--drift'), w.shallow);

  const faults =
    verdict.dead.length +
    verdict.numbered.length +
    verdict.badAnchor.length +
    verdict.markerFaults.length +
    gone.length +
    vision.unknown.length +
    vision.byNumber.length;
  if (faults > 0) {
    reportVision(vision, read.names);
    reportFaults(verdict);
    reportGone(gone);
    // The count a red run carries too: `pnpm verify` proves a checker ran by this line, and one
    // printed only on a pass turns every red into "cannot prove it ran".
    console.error(`\ndoc-citations: ${docs.length} document(s) scanned, ${faults} fault(s)`);
    process.exit(1);
  }

  const unmeasured = verdict.ambiguous.length + verdict.unverifiable.length;
  console.log(
    `\ndoc-citations: ${docs.length} document(s) scanned, ${citations.length} citation(s), ` +
      `${citations.length - unmeasured} checked; ${identifiers.length} identifier(s) checked; ${cited.length} VISION citation(s) checked ` +
      `against ${read.names.length} principle(s)`,
  );
  // One line a passing run carries out of here: `pnpm verify` prints a checker's output
  // only when it fails, so a worklist reported nowhere else is a worklist nobody reads.
  console.log(
    `doc-citations worklist: ${verdict.drift.length} citation(s) whose file moved after the ` +
      `document, ${unmeasured} unmeasured — node scripts/check-doc-citations.mjs --all --drift`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) main();

#!/usr/bin/env node

// Language axis: no web copy string is long, explains, or pads an empty state (REQ-43 BC-1, BC-2,
// BC-4, BC-6), neither is a sentence core writes for a page (BC-11), and no component writes its
// English inline, where none of this could read it. Every English string in the
// copy files — packages/web-v2/src/**/copy*.json and lib/i18n/copy/** — and every English template
// of the sentence registries `sentences` names is at most `budget` words, a refusal or confirmation
// at most `refusalBudget`, an empty state at most `emptyBudget`, and an explanation is refused at any
// length. What a string is comes from the segment conventions `.forge/conformance.json` declares for
// its key, and then from the string itself: a text of one of the declared `explainShapes` explains,
// and one `emptyLead` matches is an empty state, whatever its key. A convention or a shape it does not
// declare stops the check, since reading nothing as an explanation would pass every page.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { checkerConfig } from './lib/checker-config.mjs';
import {
  everyCopyOf,
  faults,
  fieldSentencesOf,
  inlineCopyOf,
  inlineFaults,
  keyedMapsOf,
  overBudget,
  returnedCopyOf,
  sentencesOf,
} from './lib/copy-budget.mjs';
import { dieAs, ROOT, walkFiles } from './lib/gate.mjs';

const die = dieAs('copy-budget');
const DEFAULTS = {
  scanRoot: 'packages/web-v2/src',
  copyDirs: ['packages/web-v2/src/lib/i18n/copy'],
  budget: 12,
  refusalBudget: 20,
  emptyBudget: 2,
};
const CFG = checkerConfig(ROOT, 'copy-budget', DEFAULTS, die);
const pattern = (where, value) => {
  if (typeof value !== 'string' || value === '')
    die(`.forge/conformance.json ${where} is not declared: a key's kind cannot be read`);
  try {
    return new RegExp(value);
  } catch (err) {
    die(`${where} is not a valid pattern: ${err.message}`);
  }
};
const segments = {};
for (const name of ['emptySegments', 'explainSegments', 'emptyLead'])
  segments[name] = pattern(`checkers.copy-budget.${name}`, CFG[name]);
if (!Array.isArray(CFG.explainShapes) || CFG.explainShapes.length === 0)
  die(
    'checkers.copy-budget declares no explainShapes: a sentence that explains under any key would pass',
  );
segments.explainShapes = CFG.explainShapes.map((shape, i) => {
  const where = `checkers.copy-budget.explainShapes[${i}]`;
  if (typeof shape?.name !== 'string' || shape.name === '' || typeof shape?.why !== 'string')
    die(`${where} must name the shape (\`name\`), its \`pattern\` and \`why\` it explains`);
  return {
    name: shape.name,
    pattern: pattern(`${where}.pattern`, shape.pattern),
  };
});
// A gloss and an empty state are read from the text wherever it lives (ISS-496 round 4), so both lists
// are required: declaring none would read every page's explanations and empty states as plain copy.
for (const list of ['glossShapes', 'emptyShapes']) {
  if (!Array.isArray(CFG[list]) || CFG[list].length === 0)
    die(
      `checkers.copy-budget declares no ${list}: a string of that shape would pass wherever it is written`,
    );
  segments[list] = CFG[list].map((shape, i) => {
    const where = `checkers.copy-budget.${list}[${i}]`;
    if (typeof shape?.name !== 'string' || shape.name === '' || typeof shape?.why !== 'string')
      die(`${where} must name the shape (\`name\`), its \`pattern\` and \`why\``);
    return { name: shape.name, pattern: pattern(`${where}.pattern`, shape.pattern) };
  });
}
if (!Array.isArray(CFG.sentences) || CFG.sentences.length === 0)
  die(
    'checkers.copy-budget declares no sentences: the sentences core writes for pages would go unread',
  );
if (!Array.isArray(CFG.refusalKeys) || CFG.refusalKeys.some((k) => typeof k !== 'string'))
  die(
    'checkers.copy-budget.refusalKeys must list the exact copy keys that are a refusal or confirmation: a key is never read as one from its name',
  );
segments.refusalKeys = new Set(CFG.refusalKeys);
if ('baseline' in CFG)
  die(
    'checkers.copy-budget declares a baseline; the copy budget holds every string and carries none',
  );

const inCopyDir = (path) => CFG.copyDirs.some((dir) => path.startsWith(`${dir}/`));
const files = walkFiles(CFG.scanRoot, {
  skipDirs: ['node_modules', '.next'],
  keep: (path, name) =>
    name.endsWith('.json') && (/^copy[^/]*\.json$/.test(name) || inCopyDir(path)),
}).sort();
if (files.length === 0)
  die(`no copy file under ${CFG.scanRoot}: the scan read nothing, which is not a pass`);

const entries = [];
for (const file of files) {
  let doc;
  try {
    doc = JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
  } catch (err) {
    die(`${file} is not valid JSON: ${err.message}`);
  }
  for (const [key, text] of Object.entries(doc.en ?? {})) {
    if (typeof text !== 'string') die(`${file} · ${key}: an English copy value must be a string`);
    entries.push({ file, key, text });
  }
}

const over = overBudget(entries, { ...CFG, ...segments });
const known = new Set(entries.map((e) => e.key));

// A registry's own `emptySegments` replaces the copy files' one for its keys: core names a sentence
// by the reason it gives (`noRunner`, `noToken`), so `no<X>` there is a reason, not an empty state.
let sentences = 0;
for (const [i, registry] of CFG.sentences.entries()) {
  const where = `checkers.copy-budget.sentences[${i}]`;
  const bySymbol = typeof registry?.symbol === 'string';
  const byFields = typeof registry?.fields === 'string';
  if (typeof registry?.file !== 'string' || bySymbol === byFields)
    die(
      `${where} must name a \`file\` and either the \`symbol\` of its registry or the \`fields\` its records hold sentences in`,
    );
  if (!existsSync(join(ROOT, registry.file)))
    die(`${where}.file ${registry.file} does not exist: its sentences would go unread`);
  let read;
  try {
    const source = readFileSync(join(ROOT, registry.file), 'utf8');
    read = bySymbol
      ? sentencesOf(source, registry.file, registry.symbol)
      : fieldSentencesOf(source, registry.file, pattern(`${where}.fields`, registry.fields));
  } catch (err) {
    die(err.message);
  }
  const own = { ...segments };
  if ('emptySegments' in registry)
    own.emptySegments = pattern(`${where}.emptySegments`, registry.emptySegments);
  if ('emptyLead' in registry) own.emptyLead = pattern(`${where}.emptyLead`, registry.emptyLead);
  for (const [k, v] of overBudget(read, { ...CFG, ...own })) over.set(k, v);
  for (const e of read) known.add(e.key);
  sentences += read.length;
}
// A key listed as a refusal that no file holds would read as a copy string once its string came
// back, and say nothing: a listed key must exist.
for (const key of CFG.refusalKeys)
  if (!known.has(key))
    die(
      `checkers.copy-budget.refusalKeys names ${key}, which no copy file or registry holds: drop it`,
    );

// Copy a component writes inline is copy the budget above cannot read, so none is allowed: a person-
// facing English string in a `.tsx` or `.ts` under the scan root lives in its feature's copy file. A test file
// and the test fixtures are not pages; `inline.skip` names the directories REQ-43 scopes out.
const inline = CFG.inline;
if (!inline || typeof inline !== 'object')
  die('checkers.copy-budget declares no `inline`: copy written inside a component would go unread');
const attributes = pattern('checkers.copy-budget.inline.attributes', inline.attributes);
if (!Array.isArray(inline.skip))
  die('checkers.copy-budget.inline.skip must be a list of { dir, why }');
for (const [i, entry] of inline.skip.entries()) {
  if (typeof entry?.dir !== 'string' || typeof entry?.why !== 'string' || entry.why === '')
    die(`checkers.copy-budget.inline.skip[${i}] must name a \`dir\` and \`why\` it is not a page`);
  if (!existsSync(join(ROOT, entry.dir)))
    die(`checkers.copy-budget.inline.skip[${i}] names ${entry.dir}, which does not exist: drop it`);
}
const skipped = (path) =>
  inline.skip.some(({ dir }) => path.startsWith(`${dir}/`)) || /\.test\.tsx?$/.test(path);
const components = walkFiles(CFG.scanRoot, {
  skipDirs: ['node_modules', '.next'],
  keep: (path, name) => /\.tsx?$/.test(name) && !name.endsWith('.d.ts') && !skipped(path),
}).sort();
if (components.length === 0)
  die(`no source file under ${CFG.scanRoot}: the inline scan read nothing, which is not a pass`);
const written = components.flatMap((file) =>
  inlineCopyOf(readFileSync(join(ROOT, file), 'utf8'), file, attributes),
);

// What a function returns and a code-keyed map holds is copy too (ISS-1477), held to the same words:
// a key naming a refusal or confirmation gets `refusalBudget`, the rest `budget`. Only the length is
// read here: a returned string is not an empty state or an explanation by its shape.
const lengthOnly = {
  ...CFG,
  ...segments,
  emptySegments: /(?!)/,
  explainSegments: /(?!)/,
  explainShapes: [],
  emptyLead: segments.emptyLead,
};
const overReturned = overBudget(
  components.flatMap((file) => returnedCopyOf(readFileSync(join(ROOT, file), 'utf8'), file)),
  lengthOnly,
);

// Every sentence a file writes, wherever it writes it: a constant a component renders, an array
// element, a `toast.error("…")` argument, a returned concatenation, and the sentences of the contracts
// and core files `sources` names, which reach a page through a route (REQ-43 BC-2, BC-11). Held to the
// same words; a string the shapes above already read is not counted twice.
if (!Array.isArray(CFG.sources) || CFG.sources.length === 0)
  die(
    'checkers.copy-budget declares no `sources`: the contracts and core sentences would go unread',
  );
const seen = new Set([...overReturned.values()].map((o) => `${o.file}:${o.line}`));
const readEvery = (file, only, except, props = null) => {
  try {
    return everyCopyOf(readFileSync(join(ROOT, file), 'utf8'), file, only, except, props);
  } catch (err) {
    die(err.message);
  }
};
const sourceFiles = [];
for (const [i, src] of CFG.sources.entries()) {
  const where = `checkers.copy-budget.sources[${i}]`;
  if (typeof src?.why !== 'string' || src.why === '')
    die(`${where} must say \`why\` its sentences reach a page`);
  if (typeof src.file === 'string') {
    if (!existsSync(join(ROOT, src.file))) die(`${where}.file ${src.file} does not exist`);
    sourceFiles.push({
      file: src.file,
      only: src.only ?? null,
      except: src.except ?? null,
      props: src.props ? pattern(`${where}.props`, src.props) : null,
    });
  } else if (typeof src.dir === 'string') {
    const match = pattern(`${where}.match`, src.match);
    const files = walkFiles(src.dir, {
      skipDirs: ['node_modules'],
      keep: (_p, name) => match.test(name),
    })
      .filter((f) => !/\.test\.tsx?$/.test(f) && !(src.skip ?? []).includes(f.split('/').pop()))
      .sort();
    if (files.length === 0) die(`${where} matches no file under ${src.dir}: it would read nothing`);
    // `props` reads only the value of a property it names, in every file of the directory: a page
    // line written into a column (`voidReason`) is read in a file nobody listed (ISS-1746).
    const props = src.props ? pattern(`${where}.props`, src.props) : null;
    // A property name spelled in the file is the cheap test of whether it can hold one: most of core
    // writes none, and parsing every file for nothing is the check's whole cost.
    const spelled = props && new RegExp(props.source.replace(/^\^\(?|\)?\$$/g, ''));
    for (const file of files) {
      if (spelled && !spelled.test(readFileSync(join(ROOT, file), 'utf8'))) continue;
      sourceFiles.push({
        file,
        only: null,
        except: src.except?.[file.split('/').pop()] ?? null,
        props,
      });
    }
  } else
    die(`${where} must name a \`file\` (with its optional \`only\`) or a \`dir\` and \`match\``);
}
const read = new Set();
const everyRead = [
  ...components.flatMap((file) => readEvery(file, null, null)),
  ...sourceFiles.flatMap(({ file, only, except, props }) => readEvery(file, only, except, props)),
].filter((e) => {
  if (seen.has(`${e.file}:${e.line}`)) return false;
  const again = `${e.file}:${e.line}:${e.text}`;
  if (read.has(again)) return false;
  read.add(again);
  return true;
});
const overEvery = overBudget(everyRead, lengthOnly);

// A keyed map of strings in core that no source above reads is a page line nobody holds to the budget
// (ISS-1746: a "Reviewer not recorded for this item" in a map of a file the check never opened). Each
// top-level `Record<…, string>` under `keyedMaps.dir` is read by a source, classified `notPage` with
// why, or `deferred` (a page line over the budget today, priced: it names what ends it, and the entry
// must still be refused or it is dropped).
const keyed = CFG.keyedMaps;
if (!keyed || typeof keyed.dir !== 'string' || !Array.isArray(keyed.notPage))
  die(
    'checkers.copy-budget.keyedMaps must name a `dir`, its `notPage` list and its `deferred` list',
  );
const deferred = keyed.deferred ?? [];
for (const [list, entries] of [
  ['notPage', keyed.notPage],
  ['deferred', deferred],
])
  for (const [i, entry] of entries.entries()) {
    const where = `checkers.copy-budget.keyedMaps.${list}[${i}]`;
    const path = entry?.file ?? entry?.dir;
    if (typeof path !== 'string' || typeof entry.why !== 'string' || entry.why === '')
      die(`${where} must name a \`file\` or \`dir\` and \`why\``);
    if (list === 'deferred' && (typeof entry.ends !== 'string' || !Array.isArray(entry.names)))
      die(`${where} is an amnesty: it names the \`names\` it holds and what \`ends\` it`);
    if (!existsSync(join(ROOT, path))) die(`${where} names ${path}, which does not exist: drop it`);
  }
const readWhole = new Map();
for (const { file, only, props } of sourceFiles) if (!props) readWhole.set(file, only);
const inDeferred = (file, name) => deferred.some((d) => d.file === file && d.names.includes(name));
const notPage = (file) =>
  keyed.notPage.some((e) => (e.file ? e.file === file : file.startsWith(`${e.dir}/`)));
const unclassified = [];
const deferredHeld = new Set();
for (const file of walkFiles(keyed.dir, {
  skipDirs: ['node_modules'],
  keep: (_p, name) => name.endsWith('.ts') && !/\.test\.ts$/.test(name) && !name.endsWith('.d.ts'),
}).sort()) {
  const source = readFileSync(join(ROOT, file), 'utf8');
  if (!/Record<|\[\w+:\s*\w+\]:\s*string/.test(source)) continue;
  for (const name of keyedMapsOf(source, file)) {
    const only = readWhole.get(file);
    if (readWhole.has(file) && (only === null || only.includes(name))) continue;
    if (inDeferred(file, name)) deferredHeld.add(`${file}:${name}`);
    else if (!notPage(file))
      unclassified.push(
        `${file} · ${name}: a keyed map of strings no source reads and \`keyedMaps.notPage\` does not classify: read it (\`sources\`, \`only\`) or say why it is not a page`,
      );
  }
}
const overDeferred = new Map();
for (const d of deferred) {
  const read = readEvery(d.file, d.names, null);
  const refused = overBudget(read, lengthOnly);
  for (const n of d.names)
    if (!deferredHeld.has(`${d.file}:${n}`))
      die(
        `checkers.copy-budget.keyedMaps.deferred names ${d.file} · ${n}, which is no unread keyed map: drop it`,
      );
  if (refused.size === 0)
    die(
      `checkers.copy-budget.keyedMaps.deferred names ${d.file}, whose strings now hold the budget: ${d.ends} — drop the entry`,
    );
  for (const [k, v] of refused) overDeferred.set(k, v);
}

const found = [
  ...faults(over),
  ...inlineFaults(written),
  ...faults(overReturned),
  ...faults(overEvery),
  ...unclassified,
];
console.log(
  `copy-budget: ${entries.length} string(s) in ${files.length} file(s), ${sentences} sentence(s) in ${CFG.sentences.length} registry file(s) and ${components.length + sourceFiles.length} source file(s) read, ${over.size + overReturned.size + overEvery.size} over budget, ${written.length} written inline, ${deferredHeld.size} keyed map(s) deferred`,
);
if (found.length === 0) process.exit(0);
console.error(
  `\ncopy-budget: ${found.length} refusal(s) — at most ${CFG.budget} words, ${CFG.refusalBudget} for a refusal or confirmation, ${CFG.emptyBudget} for an empty state, none that explains, by its key or its shape, none written inline:\n  ${found.slice(0, 400).join('\n  ')}${found.length > 400 ? `\n  (+${found.length - 400} more)` : ''}\n`,
);
process.exit(1);

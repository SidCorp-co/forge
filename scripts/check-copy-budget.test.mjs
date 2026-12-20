// @direct-test-of scripts/check-copy-budget.mjs
// @direct-test-of scripts/lib/copy-budget.mjs
// @direct-test-of .forge/conformance.json
// @direct-test-of packages/core/src/issues/pipeline-health-reasons.ts
//
// ISS-1737 (L-216): the copy-budget gate refuses an over-budget string wherever the web writes it,
// naming source file and key, and carries no baseline. Each case runs the real script over a fixture
// root, so the wiring (the scan, the sources, the refusal and its exit code) is what goes red, not
// only the pure readers. The fixture sits under the checkout so `typescript` resolves.

import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = 'packages/web-v2/src';
// A sentence of `n` words: capitalised and ended, so the reader takes it for copy and not for data.
const long = (n) =>
  `The ${Array.from({ length: n - 1 }, (_, i) => `word${'abcdefghij'[i % 10]}`).join(' ')}.`;

const PLACEHOLDER = '$' + '{x}';
let root;
const BASE = { 'packages/core/src/said.ts': 'export const OK = "Fine.";\n' };
const put = (rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const real = JSON.parse(readFileSync(join(REPO, '.forge/conformance.json'), 'utf8')).checkers[
  'copy-budget'
];

const run = (extra = {}, files = {}) => {
  const config = {
    ...real,
    refusalKeys: [],
    sources: [{ file: 'packages/core/src/said.ts', why: 'fixture' }],
    sentences: [
      { file: 'packages/contracts/src/said-keys.ts', symbol: 'SAID' },
      { file: 'packages/contracts/src/checklist-registry.ts', fields: '^prompt$' },
    ],
    inline: { ...real.inline, skip: [] },
    keyedMaps: { dir: 'packages/core/src', notPage: [], deferred: [] },
    ...extra,
  };
  put('.forge/conformance.json', JSON.stringify({ checkers: { 'copy-budget': config } }));
  const written = [];
  for (const [rel, text] of Object.entries(files)) {
    put(rel, text);
    written.push(rel);
  }
  const r = spawnSync('node', [join(root, 'scripts/check-copy-budget.mjs')], {
    cwd: root,
    encoding: 'utf8',
  });
  for (const rel of written)
    if (rel in BASE) put(rel, BASE[rel]);
    else rmSync(join(root, rel), { force: true });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

beforeAll(() => {
  root = mkdtempSync(join(REPO, '.claude', 'copy-budget-1737-'));
  for (const f of [
    'check-copy-budget.mjs',
    'lib/checker-config.mjs',
    'lib/copy-budget.mjs',
    'lib/gate.mjs',
  ])
    cpSync(join(REPO, 'scripts', f), join(root, 'scripts', f));
  put(`${WEB}/features/a/copy.json`, '{"en":{"a.title":"Runs"}}');
  put(`${WEB}/features/a/page.tsx`, 'export const A = () => null;\n');
  put('packages/core/src/said.ts', BASE['packages/core/src/said.ts']);
  put('packages/contracts/src/said-keys.ts', 'export const SAID = { ok: { en: "Fine." } };\n');
  put(
    'packages/contracts/src/checklist-registry.ts',
    'export const R = [{ id: "k", prompt: "Fine." }];\n',
  );
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('check-copy-budget over a fixture root (ISS-1737)', () => {
  it('passes a clean tree', () => {
    const r = run();
    expect(r.out).toContain('0 over budget');
    expect(r.status).toBe(0);
  });

  it('refuses a returned 27-word sentence, naming its file, line and function', () => {
    const r = run(
      {},
      {
        [`${WEB}/lib/api/said.ts`]: `export function mergeSentence(): string {\n  return ${JSON.stringify(long(27))};\n}\n`,
      },
    );
    expect(r.status).toBe(1);
    expect(r.out).toContain(`${WEB}/lib/api/said.ts:2 · mergeSentence: 27 words, budget 12`);
  });

  it('refuses a 27-word entry of a code-keyed map, naming the file and the code', () => {
    const r = run(
      {},
      {
        [`${WEB}/lib/api/codes.ts`]: `export const BY_CODE: Record<string, string> = {\n  CLOSE_REQUIRES_SHIPPED: ${JSON.stringify(long(27))},\n};\n`,
      },
    );
    expect(r.status).toBe(1);
    expect(r.out).toContain(`${WEB}/lib/api/codes.ts:2 · BY_CODE.CLOSE_REQUIRES_SHIPPED: 27 words`);
  });

  it('refuses a sentence of a listed contracts or core source file', () => {
    const r = run(
      {},
      { 'packages/core/src/said.ts': `export const WHY = ${JSON.stringify(long(30))};\n` },
    );
    expect(r.status).toBe(1);
    expect(r.out).toContain('packages/core/src/said.ts:1 · WHY.const: 30 words');
  });

  it('still refuses a 15-word title and a 25-word saveError in a copy file, by file and key', () => {
    const r = run(
      {},
      {
        [`${WEB}/features/b/copy.json`]: JSON.stringify({
          en: { 'b.title': long(15), 'b.saveError': long(25) },
        }),
      },
    );
    expect(r.status).toBe(1);
    expect(r.out).toContain(`${WEB}/features/b/copy.json · b.title: 15 words, budget 12`);
    expect(r.out).toContain(`${WEB}/features/b/copy.json · b.saveError: 25 words, budget 12`);
  });

  it('refuses a baseline instead of excluding the offenders it would list', () => {
    const r = run(
      { baseline: { [`${WEB}/lib/api/said.ts`]: 1 } },
      { [`${WEB}/lib/api/said.ts`]: `export const s = () => ${JSON.stringify(long(27))};\n` },
    );
    expect(r.status).not.toBe(0);
    expect(r.out).toContain(
      'declares a baseline; the copy budget holds every string and carries none',
    );
  });

  describe('keyed maps and composed messages of core files nobody listed (ISS-1746)', () => {
    const MAP = 'packages/core/src/zz/line.ts';
    const planted = `export const LINE: Record<'none' | 'late', string> = {\n  none: 'Reviewer not recorded for this item',\n  late: 'Nobody has said who carries this item',\n};\n`;
    const dirs = [{ dir: 'packages/core/src/zz', why: 'fixture: not a page' }];

    it('refuses a keyed map of strings that no source reads and no classification names', () => {
      const r = run({}, { [MAP]: planted });
      expect(r.status).toBe(1);
      expect(r.out).toContain(`${MAP} · LINE: a keyed map of strings no source reads`);
    });

    it('refuses the planted over-limit strings of that map once it is read, naming the rule', () => {
      const r = run(
        { sources: [{ file: MAP, only: ['LINE'], why: 'fixture' }] },
        { [MAP]: planted },
      );
      expect(r.status).toBe(1);
      expect(r.out).toContain(`${MAP}:2 · LINE.property: 6 words, budget 2 for an empty state`);
      expect(r.out).toContain(`${MAP}:3 · LINE.property: 7 words, budget 2 for an empty state`);
    });

    it('lets a classified map through, and a read map that holds the budget', () => {
      expect(
        run(
          { keyedMaps: { dir: 'packages/core/src', notPage: dirs, deferred: [] } },
          { [MAP]: planted },
        ).status,
      ).toBe(0);
      const fine = "export const LINE: Record<'a', string> = { a: 'Runner offline' };\n";
      expect(
        run({ sources: [{ file: MAP, only: ['LINE'], why: 'fixture' }] }, { [MAP]: fine }).status,
      ).toBe(0);
    });

    it('refuses a composed voidReason in a core file no source lists, and one at the budget passes', () => {
      const props = [
        { dir: 'packages/core/src/zz', match: '\\.ts$', props: '^voidReason$', why: 'fixture' },
      ];
      const over = `export const f = (x: string) => ({ voidReason: \`Nobody has said who carries this item (${PLACEHOLDER})\` });\n`;
      const r = run({ sources: props }, { [MAP]: over });
      expect(r.status).toBe(1);
      expect(r.out).toContain(`${MAP}:1 · f.property: 9 words, budget 2 for an empty state`);
      const fine = `export const f = (x: string) => ({ voidReason: \`the run was cancelled (${PLACEHOLDER})\`, other: "A long sentence in another property that is not read here at all, by name" });\n`;
      expect(run({ sources: props }, { [MAP]: fine }).status).toBe(0);
    });

    it('stops on a deferred entry whose strings now hold the budget: the amnesty ends', () => {
      const fine = "export const LINE: Record<'a', string> = { a: 'Runner offline' };\n";
      const deferred = [{ file: MAP, names: ['LINE'], why: 'fixture', ends: 'cut to the budget' }];
      const r = run(
        { keyedMaps: { dir: 'packages/core/src', notPage: [], deferred } },
        { [MAP]: fine },
      );
      expect(r.status).not.toBe(0);
      expect(r.out).toContain('whose strings now hold the budget');
      expect(
        run({ keyedMaps: { dir: 'packages/core/src', notPage: [], deferred } }, { [MAP]: planted })
          .status,
      ).toBe(0);
    });
  });

  it('passes the real tree, so every core map the planted strings would sit in holds the budget (ISS-1746)', () => {
    const r = spawnSync('node', [join(REPO, 'scripts/check-copy-budget.mjs')], {
      cwd: REPO,
      encoding: 'utf8',
    });
    expect(`${r.stdout}${r.stderr}`).toMatch(/0 over budget/);
    expect(r.status).toBe(0);
  }, 60_000);
});

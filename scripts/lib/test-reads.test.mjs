// A file a test reads by path selects that test and is part of its cache key (ISS-2292, ISS-2033):
// the merge check cannot pass a change to such a file with its test left out or inherited.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { indexTests, knownFiles, selectDirect, VITEST_COLLECTIONS } from './direct-tests.mjs';
import { inputsOf, newContext } from './test-cache.mjs';
import { judge } from './test-reachability.mjs';

const BY_URL = 'packages/core/src/docs/by-url.test.ts';
const BY_TEMPLATE = 'packages/core/src/lessons/by-template.test.ts';
const BY_HELPER = 'packages/core/src/docs/by-helper.test.ts';

const FILES = {
  'packages/core/tsconfig.json': '{}',
  'packages/core/tests/fixtures/documents/a.md': '# a\n',
  'packages/core/tests/fixtures/threads/t.json': '{}\n',
  'packages/core/src/lessons/fixtures/case-1.json': '{}\n',
  'packages/core/src/docs/plain.ts': 'export const x = 1;\n',
  [BY_URL]: [
    "import { readFileSync } from 'node:fs';",
    "readFileSync(new URL('../../tests/fixtures/documents/a.md', import.meta.url));",
    '',
  ].join('\n'),
  [BY_TEMPLATE]: [
    "import { readFileSync } from 'node:fs';",
    'const load = (n) => readFileSync(new URL(`./fixtures/case-${n}.json`, import.meta.url));',
    '',
  ].join('\n'),
  'packages/core/tests/helpers/threads.ts': [
    "import { readFileSync } from 'node:fs';",
    "export const thread = () => readFileSync(new URL('../fixtures/threads/t.json', import.meta.url));",
    '',
  ].join('\n'),
  [BY_HELPER]: "import { thread } from '../../tests/helpers/threads.js';\n",
  'ops/checks/checks.cjs': 'module.exports = {};\n',
  'ops/checks/checks.test.mjs': "import './checks.cjs';\n",
  'packages/argument-tree/tsconfig.json': '{}',
  'packages/argument-tree/src/rules.ts': 'export const r = 1;\n',
  'packages/argument-tree/tests/rules.test.ts': "import { r } from '../src/rules.js';\n",
};

let root;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'test-reads-2292-'));
  for (const [rel, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  spawnSync('git', ['init', '-q'], { cwd: root });
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const selected = (touched) =>
  selectDirect([touched], indexTests(root, knownFiles(root)))
    .collections.flatMap((c) => c.files.map((f) => f.test))
    .sort();

describe('a file a test reads by path', () => {
  it('selects the test that opens it by URL', () => {
    expect(selected('packages/core/tests/fixtures/documents/a.md')).toEqual([BY_URL]);
  });

  it('selects the test that builds the rest of the path under fixtures/', () => {
    expect(selected('packages/core/src/lessons/fixtures/case-1.json')).toEqual([BY_TEMPLATE]);
  });

  it('is in the cache key of the test, also through a helper, so a changed fixture misses', () => {
    const manifest = {
      lockfile: 'packages/core/tsconfig.json',
      env: [],
      commonInputs: [],
      collectionInputs: [],
      generationInputs: [],
      fixtureExts: [],
    };
    const core = { ...VITEST_COLLECTIONS.find((c) => c.name === '@forge/core'), builds: [] };
    const keyOf = (file) =>
      inputsOf(root, { collection: core, file }, newContext(root, manifest, { env: {} })).key;
    for (const [file, fixture] of [
      [BY_URL, 'packages/core/tests/fixtures/documents/a.md'],
      [BY_HELPER, 'packages/core/tests/fixtures/threads/t.json'],
    ]) {
      const before = keyOf(file);
      writeFileSync(join(root, fixture), 'changed\n');
      expect(keyOf(file), file).not.toBe(before);
    }
  });
});

describe('a test the direct selection cannot run', () => {
  it('has a collection under ops and argument-tree, which CI runs', () => {
    expect(selected('ops/checks/checks.cjs')).toEqual(['ops/checks/checks.test.mjs']);
    expect(selected('packages/argument-tree/src/rules.ts')).toEqual([
      'packages/argument-tree/tests/rules.test.ts',
    ]);
  });

  it('is refused where no collection names it or its config would filter it out', () => {
    const inCore = 'packages/core/src/a.test.ts';
    const nowhere = 'tools/b.test.mjs';
    const elsewhere = 'packages/web-v2/src/c.test.ts';
    const verdict = judge({
      testFiles: [inCore, nowhere, elsewhere],
      collectedPerRunner: {
        'packages/core/vitest.config.ts': [inCore, nowhere, elsewhere],
        'packages/web-v2/vitest.config.ts': [],
      },
      declaredSkips: {},
      skipHits: [],
    });
    expect(verdict.unselectable).toEqual([nowhere, elsewhere]);
    expect(verdict.code).toBe(1);
  });
});

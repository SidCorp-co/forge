// @direct-test-of scripts/lib/test-cache.mjs
// @direct-test-of scripts/test-cache.mjs
// @direct-test-of scripts/lib/direct-test-run.mjs
// @direct-test-of .forge/test-cache.json
// @gate-input whole-tree — the pin reads which scripts import the cache
//
// REQ-140 BC-7 (ISS-2033): the invalidation matrix, the integration and whole-suite bypasses, the
// trusted writer, the red nightly, and the tests a report keeps apart.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runSelection } from './direct-test-run.mjs';
import { VITEST_COLLECTIONS } from './direct-tests.mjs';
import {
  cacheabilityOf,
  generateWriterKey,
  INPUT_KINDS,
  inputsOf,
  newContext,
  openTestCache,
  readCacheManifest,
  recordRedNightly,
  testResultsOf,
} from './test-cache.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CORE = VITEST_COLLECTIONS.find((c) => c.name === '@forge/core');
const INTEGRATION = VITEST_COLLECTIONS.find((c) => c.integration);
const TEST = 'packages/core/src/x/a.test.ts';
const HEAD = 'a'.repeat(40);
const trusted = generateWriterKey();
const stranger = generateWriterKey();

const FILES = {
  '.npmrc': 'node-linker=hoisted\n',
  'package.json': '{"packageManager":"pnpm@9.15.0"}\n',
  'pnpm-lock.yaml': 'lockfileVersion: 9\n',
  'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
  'turbo.json': '{}\n',
  'scripts/lib/whole-tree-guard.mjs': 'export {};\n',
  'packages/core/package.json': '{"name":"@forge/core"}\n',
  'packages/core/tsconfig.json': '{"compilerOptions":{"paths":{}}}\n',
  'packages/core/vitest.config.ts': 'export default {};\n',
  'packages/core/src/modules.json': '{"modules":[]}\n',
  'packages/core/src/x/a.ts': 'export const a = 1;\n',
  'packages/core/src/x/data.json': '{"v":1}\n',
  'packages/core/tests/helpers/h.ts': 'export const h = 1;\n',
  'packages/contracts/src/index.ts': 'export const c = 1;\n',
  [TEST]:
    "import { a } from './a.js';\nimport { h } from '../../tests/helpers/h.js';\nexport const t = a + h;\n",
};

let root;
const put = (rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const manifest = () => ({
  ...JSON.parse(readFileSync(join(REPO, '.forge/test-cache.json'), 'utf8')),
  localWriter: false,
  trustedWriters: [{ id: 'ci', publicKey: trusted.publicKey }],
});
const keyOf = (over = {}, task = { collection: CORE, file: TEST }) => {
  const ctx = {
    ...newContext(root, manifest(), { env: { TZ: 'UTC' }, toolchain: { node: 'v24' } }),
    ...over,
  };
  return inputsOf(root, task, ctx);
};
const writerEnv = {
  CI: 'true',
  FORGE_TEST_CACHE_SIGNING_KEY: trusted.privateKey,
  FORGE_TEST_CACHE_KEY_ID: 'ci',
};

beforeEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), 'test-cache-2033-'));
  spawnSync('git', ['init', '-q'], { cwd: root });
  for (const [rel, text] of Object.entries(FILES)) put(rel, text);
  put('.forge/test-cache.json', JSON.stringify(manifest()));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('the invalidation matrix', () => {
  const changed = (a, b) => INPUT_KINDS.filter((k) => a.parts[k] !== b.parts[k]);

  it('keys an unchanged hermetic task the same, so it hits', () => {
    expect(keyOf().key).toBe(keyOf().key);
    expect(keyOf().key).toMatch(/^[0-9a-f]{64}$/);
  });

  const cases = [
    ['a helper', 'helpers', () => put('packages/core/tests/helpers/h.ts', 'export const h = 2;\n')],
    ['the lockfile', 'lockfile', () => put('pnpm-lock.yaml', 'lockfileVersion: 9\nx: 1\n')],
    ['a fixture', 'fixtures', () => put('packages/core/src/x/data.json', '{"v":2}\n')],
    [
      'code the test imports',
      'code',
      () => put('packages/core/src/x/a.ts', 'export const a = 2;\n'),
    ],
    [
      'a workspace package the collection loads built',
      'code',
      () => put('packages/contracts/src/index.ts', 'export const c = 2;\n'),
    ],
    ['the test file', 'tests', () => put(TEST, `${FILES[TEST]}// edited\n`)],
    [
      'a generator input',
      'generation',
      () => put('packages/core/src/modules.json', '{"modules":["m"]}\n'),
    ],
    [
      'the collection config',
      'config',
      () => put('packages/core/vitest.config.ts', 'export default { x: 1 };\n'),
    ],
    [
      'the root package manifest',
      'config',
      () => put('package.json', '{"packageManager":"pnpm@9.16.0"}\n'),
    ],
  ];
  for (const [label, kind, mutate] of cases) {
    it(`a change to ${label} misses the cache, through ${kind} alone`, () => {
      const before = keyOf();
      mutate();
      const after = keyOf();
      expect(after.key).not.toBe(before.key);
      expect(changed(before, after)).toContain(kind);
    });
  }

  it('an env value, the toolchain and the test selection each change the key alone', () => {
    const base = keyOf();
    const env = inputsOf(
      root,
      { collection: CORE, file: TEST },
      {
        ...newContext(root, manifest(), {
          env: { TZ: 'Asia/Ho_Chi_Minh' },
          toolchain: { node: 'v24' },
        }),
      },
    );
    expect(changed(base, env)).toEqual(['env']);
    const toolchain = keyOf({ toolchain: { node: 'v25' } });
    expect(changed(base, toolchain)).toEqual(['toolchain']);
    const other = keyOf({}, { collection: { ...CORE, name: 'web-v2' }, file: TEST });
    expect(changed(base, other)).toEqual(['selection']);
    expect(new Set([base.key, env.key, toolchain.key, other.key]).size).toBe(4);
  });

  it('an env variable nobody declared relevant does not move the key', () => {
    const base = keyOf();
    const ctx = newContext(root, manifest(), {
      env: { TZ: 'UTC', FORGE_RUN: 'run-1' },
      toolchain: { node: 'v24' },
    });
    expect(inputsOf(root, { collection: CORE, file: TEST }, ctx).key).toBe(base.key);
  });

  it('refuses a test whose input is the whole tree, naming it', () => {
    put(TEST, `// @gate-input whole-tree\n${FILES[TEST]}`);
    expect(keyOf().refusal).toContain(`${TEST} declares @gate-input whole-tree`);
  });
});

describe('what is never reused', () => {
  it('an integration task is not cacheable, and a whole-suite run opens no cache', () => {
    expect(cacheabilityOf(INTEGRATION)).toEqual({
      cacheable: false,
      why: 'an integration task is never reused',
    });
    expect(cacheabilityOf(CORE, { wholeSuite: true }).cacheable).toBe(false);
    const cache = openTestCache(root, writerEnv, { wholeSuite: true, head: HEAD });
    expect(cache.enabled).toBe(false);
    expect(cache.why).toContain('whole-suite');
  });

  it('with no trusted writer declared nothing is read in CI: the shipped manifest reuses no pass', () => {
    const shipped = openTestCache(REPO, { CI: 'true' }, { head: HEAD });
    expect(shipped.enabled).toBe(false);
    expect(shipped.why).toContain('no trusted writer is declared');
  });

  it('an integration file runs every time even beside a recorded pass for the same file', () => {
    const cache = openTestCache(root, writerEnv, { head: HEAD });
    const calls = [];
    const exec = (argv) => {
      calls.push(argv);
      return { ok: true, startedAt: Date.now(), durationMs: 1 };
    };
    const files = [{ test: 'packages/core/tests/integration/a-e2e.test.ts', because: ['x'] }];
    for (let i = 0; i < 2; i += 1) {
      runSelection(root, {
        unit: [],
        integ: [{ collection: INTEGRATION, files }],
        crates: [],
        integration: true,
        known: new Set(),
        exec,
        cache,
      });
    }
    expect(calls).toHaveLength(2);
    expect(cache.inherited).toEqual([]);
  });
});

describe('the cache around a direct-tests run', () => {
  const unit = () => [{ collection: CORE, files: [{ test: TEST, because: ['a.ts'] }] }];
  const go = (cache, exec) =>
    runSelection(root, {
      unit: unit(),
      integ: [],
      crates: [],
      integration: false,
      known: new Set(),
      exec,
      cache,
    });
  const okExec = (calls) => (argv) => {
    calls.push(argv);
    return { ok: true, startedAt: Date.now(), durationMs: 5 };
  };

  it('runs a miss, records its pass, and inherits it on the next run without running vitest', () => {
    const calls = [];
    const first = openTestCache(root, writerEnv, { head: HEAD });
    expect(go(first, okExec(calls))[0].result).toBe('pass');
    expect(calls).toHaveLength(1);
    expect(first.recorded).toHaveLength(1);

    const second = openTestCache(root, {}, { head: 'b'.repeat(40) });
    const [check] = go(second, okExec(calls));
    expect(calls).toHaveLength(1);
    expect(check.result).toBe('pass');
    expect(check.files).toEqual([TEST]);
    expect(check.note).toContain('inherited a recorded pass');
    expect(second.inherited).toEqual([
      { scope: '@forge/core', file: TEST, key: first.recorded[0].key, from: HEAD },
    ]);
  });

  it('a red run records nothing, and a changed input runs the test again', () => {
    const calls = [];
    const first = openTestCache(root, writerEnv, { head: HEAD });
    go(first, () => ({ ok: false, startedAt: Date.now(), durationMs: 1 }));
    expect(first.recorded).toEqual([]);
    go(first, okExec(calls));
    put('packages/core/src/x/a.ts', 'export const a = 3;\n');
    const later = openTestCache(root, {}, { head: HEAD });
    go(later, okExec(calls));
    expect(calls).toHaveLength(2);
    expect(later.inherited).toEqual([]);
  });

  it('a run outside CI only reads: it records no pass', () => {
    const local = openTestCache(root, { ...writerEnv, CI: 'false' }, { head: HEAD });
    expect(local.writes).toBe(false);
    go(local, okExec([]));
    expect(local.recorded).toEqual([]);
  });
});

describe('a local run reuses the passes of its own machine', () => {
  const localManifest = () => {
    put(
      '.forge/test-cache.json',
      JSON.stringify({ ...manifest(), localWriter: true, trustedWriters: [] }),
    );
  };
  const task = () => ({ collection: CORE, file: TEST });

  it('an unchanged task hits after it passed once, and a changed input misses', () => {
    localManifest();
    const first = openTestCache(root, {}, { head: HEAD });
    expect(first.enabled).toBe(true);
    expect(first.writes).toBe(true);
    expect(first.lookup(task()).hit).toBe(false);
    first.record(task(), first.key(task()).key);
    const again = openTestCache(root, {}, { head: HEAD });
    expect(again.lookup(task())).toMatchObject({ hit: true });
    put('packages/core/src/x/a.ts', 'export const a = 9;\n');
    expect(openTestCache(root, {}, { head: HEAD }).lookup(task()).hit).toBe(false);
  });

  it('CI never reads or writes the local writer: with none declared it is off', () => {
    localManifest();
    const ci = openTestCache(root, { CI: 'true' }, { head: HEAD });
    expect(ci.enabled).toBe(false);
    expect(ci.why).toContain('no trusted writer is declared');
  });

  it('a pass signed by another key is refused even locally', () => {
    localManifest();
    const first = openTestCache(root, {}, { head: HEAD });
    const { key } = first.key(task());
    first.record(task(), key);
    const path = join(first.dir, `${key}.json`);
    const entry = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...entry, keyId: 'mallory' }));
    expect(openTestCache(root, {}, { head: HEAD }).lookup(task())).toMatchObject({
      hit: false,
      why: expect.stringContaining('not signed by a trusted writer'),
    });
  });
});

describe('an untrusted writer cannot publish a reusable pass', () => {
  const plant = (signWith, keyId = 'ci') => {
    const writer = openTestCache(
      root,
      { CI: 'true', FORGE_TEST_CACHE_SIGNING_KEY: signWith, FORGE_TEST_CACHE_KEY_ID: keyId },
      { head: HEAD },
    );
    return writer;
  };

  it('refuses to record under a key that is not the declared writer’s private half', () => {
    expect(() => plant(stranger.privateKey)).toThrow(/not the private half of writer ci/);
    expect(() => plant(trusted.privateKey, 'someone')).toThrow(/names no writer/);
  });

  it('refuses an entry signed by a stranger, one that was edited, and one under an unknown id', () => {
    const honest = openTestCache(root, writerEnv, { head: HEAD });
    const task = { collection: CORE, file: TEST };
    const { key } = honest.key(task);
    honest.record(task, key);
    const path = join(honest.dir, `${key}.json`);
    const entry = JSON.parse(readFileSync(path, 'utf8'));
    const reader = () => openTestCache(root, {}, { head: HEAD });
    expect(reader().lookup(task).hit).toBe(true);

    writeFileSync(path, JSON.stringify({ ...entry, commit: 'c'.repeat(40) }));
    expect(reader().lookup(task)).toMatchObject({
      hit: false,
      why: expect.stringContaining('not signed by a trusted writer'),
    });
    writeFileSync(path, JSON.stringify({ ...entry, keyId: 'mallory' }));
    expect(reader().lookup(task).hit).toBe(false);
    writeFileSync(
      path,
      JSON.stringify({ ...entry, signature: Buffer.from('forged').toString('base64') }),
    );
    const refused = reader();
    expect(refused.lookup(task).hit).toBe(false);
    expect(refused.refused).toHaveLength(1);
  });
});

describe('the red nightly', () => {
  const task = { collection: CORE, file: TEST };

  it('serves no pass recorded before the nightly that names the test red, and serves one recorded after', () => {
    let clock = 1000;
    const writer = openTestCache(root, writerEnv, { head: HEAD, now: () => clock });
    writer.record(task, writer.key(task).key);
    recordRedNightly(root, writerEnv, { commit: HEAD, failed: [TEST], at: 2000 });
    const read = () => openTestCache(root, {}, { head: HEAD });
    expect(read().lookup(task)).toMatchObject({
      hit: false,
      why: expect.stringContaining('names this test red'),
    });

    clock = 3000;
    const again = openTestCache(root, writerEnv, { head: HEAD, now: () => clock });
    again.record(task, again.key(task).key);
    expect(read().lookup(task).hit).toBe(true);
  });

  it('a test the nightly does not name keeps its pass', () => {
    const writer = openTestCache(root, writerEnv, { head: HEAD, now: () => 1000 });
    writer.record(task, writer.key(task).key);
    recordRedNightly(root, writerEnv, {
      commit: HEAD,
      failed: ['packages/core/src/other.test.ts'],
      at: 2000,
    });
    expect(openTestCache(root, {}, { head: HEAD }).lookup(task).hit).toBe(true);
  });

  it('a nightly record nobody trusted turns the cache off, by name, and only a trusted writer in CI records one', () => {
    const writer = openTestCache(root, writerEnv, { head: HEAD });
    writer.record(task, writer.key(task).key);
    writeFileSync(
      join(writer.dir, 'red-nightly.json'),
      JSON.stringify({
        v: 1,
        kind: 'red-nightly',
        commit: HEAD,
        at: 1,
        failed: [],
        keyId: 'ci',
        signature: 'AA==',
      }),
    );
    const read = openTestCache(root, {}, { head: HEAD });
    expect(read.enabled).toBe(false);
    expect(read.why).toContain('red-nightly.json is not signed');
    expect(() => recordRedNightly(root, { CI: 'true' }, { commit: HEAD, failed: [] })).toThrow(
      /only a trusted writer in CI/,
    );
  });
});

describe('the tests a report keeps apart', () => {
  const check = (over) => ({
    id: 'id',
    name: 'direct-tests',
    scope: 'core',
    files: [],
    result: 'pass',
    ...over,
  });

  it('counts fresh passes and names inherited, base-red, flaky and not-run apart', () => {
    const checks = [
      check({ id: '1', files: ['a.test.ts', 'b.test.ts'] }),
      check({
        id: '2',
        name: 'integration-tests',
        scope: 'integ',
        files: ['c.test.ts', 'd.test.ts'],
        result: 'fail',
      }),
      check({
        id: '3',
        scope: 'scripts',
        files: ['n.test.mjs'],
        result: 'fail',
        note: 'DIRECT_TESTS_NOT_RUN: 1 selected file(s)',
      }),
    ];
    const results = testResultsOf({
      checks,
      inherited: [{ scope: 'core', file: 'a.test.ts', key: 'k', from: HEAD }],
      reruns: [
        { check: '2', file: 'c.test.ts', verdict: 'base-red' },
        { check: '2', file: 'd.test.ts', verdict: 'flaky' },
      ],
    });
    expect(results).toEqual({
      freshPass: 1,
      inheritedPass: [{ scope: 'core', file: 'a.test.ts', key: 'k', from: HEAD }],
      baseRed: [{ scope: 'integ', file: 'c.test.ts' }],
      flaky: [{ scope: 'integ', file: 'd.test.ts' }],
      notRun: [{ scope: 'scripts', file: 'n.test.mjs', why: 'no run reached it' }],
    });
  });

  it('sends nothing where every pass was fresh, the shape an older core still takes', () => {
    expect(testResultsOf({ checks: [check({ files: ['a.test.ts'] })] })).toBeNull();
  });
});

describe('who opens the cache', () => {
  it('only the merge check does: the whole-suite path and the developer run never read a pass', () => {
    const r = spawnSync(
      'git',
      ['grep', '-l', 'lib/test-cache.mjs', '--', 'scripts', 'packages', '.github'],
      {
        cwd: REPO,
        encoding: 'utf8',
      },
    );
    const importers = r.stdout
      .split('\n')
      .filter((p) => p && !p.endsWith('.test.mjs') && !p.endsWith('README.md'));
    expect(importers.sort()).toEqual(['scripts/merge-check.mjs', 'scripts/test-cache.mjs']);
  });
});

describe('the manifest', () => {
  it('is read whole, and a malformed one is refused by name', () => {
    expect(readCacheManifest(REPO).trustedWriters).toEqual([]);
    put('.forge/test-cache.json', '{"dir":"x"}');
    expect(() => readCacheManifest(root)).toThrow(/lockfile is not a path/);
  });
});

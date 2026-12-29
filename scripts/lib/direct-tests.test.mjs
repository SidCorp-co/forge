// The direct selection (REQ-36 BC-7, BC-17; ISS-472), over a fixture workspace in a temporary git
// repository: a touched file runs only the tests one hop from it, in every package, and nothing turns
// a selection into the whole suite.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  barrelChange,
  changedNames,
  declarationLinesOf,
  declarationsOf,
  fileModulesOf,
  importedNamesOf,
  indexTests,
  knownFiles,
  listedTestNames,
  moduleChange,
  modulePathOf,
  ownedTests,
  reExportsOf,
  runnerSelection,
  selectDirect,
  specifiersOf,
  stripJsonComments,
  tsPaths,
  whenPatternsOf,
} from './direct-tests.mjs';

// a tsconfig as the repo writes one: a comment, a trailing comma, and an `include` glob whose `*/`
// would close a comment opened by the `/*` inside `"@/*"` if strings were not read as strings
const TSCONFIG = `{
  // comments and trailing commas are what a tsconfig holds
  "compilerOptions": {
    "paths": { "@/*": ["./src/*"], "@forge/contracts/*": ["../contracts/src/*"], },
  },
  "include": ["**/*.ts", "**/*.tsx"],
}
`;

const FILES = {
  'packages/core/tsconfig.json': TSCONFIG,
  'packages/web-v2/tsconfig.json': TSCONFIG,
  'packages/contracts/tsconfig.json': TSCONFIG,
  'packages/core/src/issues/leaf.ts': 'export const leaf = 1;\n',
  'packages/core/src/issues/leaf.test.ts': "import { leaf } from './leaf.js';\n",
  'packages/core/src/issues/middle.ts':
    "import { leaf } from './leaf.js';\nexport const middle = leaf;\n",
  'packages/core/src/issues/middle.test.ts': "import { middle } from './middle.js';\n",
  'packages/core/src/issues/top.test.ts': "import { middle } from './middle.js';\n",
  'packages/core/src/issues/mocked.test.ts': "vi.mock('./leaf.js', () => ({}));\n",
  'packages/core/src/untested.ts': 'export const nobody = 0;\n',
  'packages/core/tests/integration/leaf-e2e.test.ts':
    "const { leaf } = await import('../../src/issues/leaf.js');\n",
  'packages/core/tests/integration/route-e2e.test.ts':
    '// @direct-test-of packages/core/src/issues/\nawait fetch("/api/issues");\n',
  'packages/contracts/src/vocab.ts': 'export const V = [];\n',
  'packages/contracts/src/vocab.test.ts': "import { V } from './vocab.js';\n",
  'packages/web-v2/src/lib/format.ts': "import { V } from '@forge/contracts/vocab';\nexport {};\n",
  'packages/web-v2/src/lib/format.test.ts': "import '@/lib/format';\n",
  'packages/web-v2/src/lib/page.test.tsx': "export { x } from '../lib/format';\n",
  'packages/web-v2/src/test/screens-a.tsx': 'export const SCREENS = [];\n',
  'packages/web-v2/src/test/screens-b.ts': 'export const SCREENS = [];\n',
  'packages/web-v2/src/test/screens-skip.tsx': 'export const SCREENS = [];\n',
  'packages/web-v2/src/test/aliased-x.tsx': 'export const SCREENS = [];\n',
  'packages/web-v2/src/test/commented-1.tsx': 'export const SCREENS = [];\n',
  'packages/web-v2/src/test/walk.test.tsx': [
    "// import.meta.glob('./commented-*.tsx')",
    "const all = import.meta.glob(['./screens-*.{ts,tsx}', '!./screens-skip.tsx'], { eager: true });",
    'const aliased = import.meta.glob("@/test/aliased-*.tsx");',
    '',
  ].join('\n'),
  'packages/web-v2/src/lib/loader.ts':
    "export const all = import.meta.glob('../test/screens-*.tsx');\n",
  'packages/web-v2/src/lib/loader.test.ts': "import { all } from './loader';\n",
  'scripts/lib/thing.mjs': 'export const thing = 1;\n',
  'scripts/lib/thing.test.mjs': "import { thing } from './thing.mjs';\n",
  'scripts/lib/reads-ci.test.mjs': '// @direct-test-of .github/workflows/ci.yml\n',
  '.github/workflows/ci.yml': 'on: push\n',
  'packages/runner/crates/runner-core/src/lib.rs': 'pub mod ledger;\n',
  'packages/runner/crates/runner-core/src/ledger/mod.rs': 'pub mod runs;\n',
  'packages/runner/crates/runner-core/src/ledger/runs.rs': 'fn x() {}\n',
  'packages/runner/crates/runner-core/src/ledger/runs/cancel_tests.rs': '#[test] fn c() {}\n',
  'packages/runner/crates/runner-core/src/ledger/runs/state.rs': 'fn s() {}\n',
  'packages/runner/crates/runner-core/tests/wire.rs': '#[test] fn w() {}\n',
};

let root = '';
let tests = [];

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'direct-tests-'));
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  spawnSync('git', ['init', '-q'], { cwd: root });
  tests = indexTests(root, knownFiles(root));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const selected = (touched) =>
  Object.fromEntries(
    selectDirect(touched, tests).collections.map((c) => [
      c.collection.name,
      c.files.map((f) => f.test),
    ]),
  );

describe('a touched file runs the tests one hop from it, never the import graph', () => {
  it('a core source runs its own test, its direct importers among the tests, the mock, and its integration test', () => {
    expect(selected(['packages/core/src/issues/leaf.ts'])).toEqual({
      '@forge/core': [
        'packages/core/src/issues/leaf.test.ts',
        'packages/core/src/issues/mocked.test.ts',
      ],
      '@forge/core integration': [
        'packages/core/tests/integration/leaf-e2e.test.ts',
        'packages/core/tests/integration/route-e2e.test.ts',
      ],
    });
  });

  it('does not run a test that reaches the file only through another module', () => {
    const files = selected(['packages/core/src/issues/leaf.ts'])['@forge/core'];
    expect(files).not.toContain('packages/core/src/issues/middle.test.ts');
    expect(files).not.toContain('packages/core/src/issues/top.test.ts');
  });

  it('a touched test runs itself and nothing else', () => {
    expect(selected(['packages/core/src/issues/top.test.ts'])).toEqual({
      '@forge/core': ['packages/core/src/issues/top.test.ts'],
    });
  });

  it('a web file runs its tests through the `@/` alias and a relative re-export, under the web config', () => {
    expect(selected(['packages/web-v2/src/lib/format.ts'])).toEqual({
      'web-v2': ['packages/web-v2/src/lib/format.test.ts', 'packages/web-v2/src/lib/page.test.tsx'],
    });
  });

  it('a contracts file runs its own test under the contracts config, and no web test that imports an importer', () => {
    expect(selected(['packages/contracts/src/vocab.ts'])).toEqual({
      '@forge/contracts': ['packages/contracts/src/vocab.test.ts'],
    });
  });

  it("a script runs its test under core's config, the collection that holds the scripts' tests", () => {
    const run = selectDirect(['scripts/lib/thing.mjs'], tests).collections;
    expect(
      run.map((c) => [c.collection.name, c.collection.cwd, c.files.map((f) => f.test)]),
    ).toEqual([['scripts', 'packages/core', ['scripts/lib/thing.test.mjs']]]);
  });
});

describe('a test no import reaches is selected only by its own declaration', () => {
  it('reads `@direct-test-of` for a file and for a directory', () => {
    const text = [
      '// @direct-test-of .github/workflows/ci.yml',
      ' * @direct-test-of ./scripts/',
      "const s = '// @direct-test-of not/a/declaration.ts';",
    ].join('\n');
    expect(declarationsOf(text)).toEqual(['.github/workflows/ci.yml', 'scripts/']);
    expect(declarationLinesOf(text)).toEqual([
      { path: '.github/workflows/ci.yml', line: 1 },
      { path: 'scripts/', line: 2 },
    ]);
    expect(selected(['.github/workflows/ci.yml'])).toEqual({
      scripts: ['scripts/lib/reads-ci.test.mjs'],
    });
  });

  it('reports touched code no test reaches rather than running more', () => {
    const out = selectDirect(['packages/core/src/untested.ts', 'docs/x.md'], tests);
    expect(out.collections).toEqual([]);
    expect(out.untested).toEqual(['packages/core/src/untested.ts']);
  });
});

describe('a `@direct-test-when` line narrows a declaration in the developer run, never in the merge check (ISS-769)', () => {
  const collection = { name: '@forge/core' };
  const guard = {
    path: 'packages/core/src/guard.test.ts',
    collection,
    reaches: new Set(['packages/core/src/guard.fixture.ts']),
    declares: ['packages/core/src/', 'packages/core/src/other.test.ts'],
    when: whenPatternsOf(
      'packages/core/src/guard.test.ts',
      '// @direct-test-of packages/core/src/\n// @direct-test-when \\.req\\b\n// @direct-test-when ^import\\s[^;]*\\bverify\\w*',
    ).map((w) => w.pattern),
  };
  const other = {
    path: 'packages/core/src/other.test.ts',
    collection,
    reaches: new Set(),
    declares: [],
  };
  const TEXT = {
    'packages/core/src/door.ts': 'export const who = (c: C) => c.req.header("x");\n',
    'packages/core/src/seeded.ts': "import { verifyPat } from './pat.js';\nexport { verifyPat };\n",
    'packages/core/src/pure.ts': 'export const sum = (a: number, b: number) => a + b;\n',
    'packages/core/src/guard.fixture.ts': 'export const plain = 1;\n',
    'packages/core/src/other.test.ts': "it('x', () => {});\n",
  };
  const textOf = (p) => TEXT[p] ?? null;
  const pick = (touched, opts) => {
    const out = selectDirect(touched, [guard, other], opts);
    return {
      run: out.collections.flatMap((c) =>
        c.files.map((f) => `${f.test} <- ${f.because.join(',')}`),
      ),
      narrowed: out.narrowed,
      untested: out.untested,
    };
  };

  it('compiles each line with the m flag, and refuses one that is no regex by its test and line', () => {
    expect(
      whenPatternsOf('t.test.ts', '// @direct-test-when ^a\n * @direct-test-when b$  '),
    ).toEqual([
      { pattern: /^a/m, line: 1 },
      { pattern: /b$/m, line: 2 },
    ]);
    expect(() => whenPatternsOf('t.test.ts', 'x\n// @direct-test-when (unclosed')).toThrow(
      /t\.test\.ts:2: @direct-test-when \(unclosed is not a regular expression/,
    );
  });

  it('selects a declared file whose text matches a line, and leaves out one that matches none', () => {
    expect(pick(['packages/core/src/door.ts', 'packages/core/src/seeded.ts'], { textOf })).toEqual({
      run: [
        'packages/core/src/guard.test.ts <- packages/core/src/door.ts,packages/core/src/seeded.ts',
      ],
      narrowed: [],
      untested: [],
    });
    expect(pick(['packages/core/src/pure.ts'], { textOf })).toEqual({
      run: [],
      narrowed: [{ test: 'packages/core/src/guard.test.ts', files: ['packages/core/src/pure.ts'] }],
      untested: ['packages/core/src/pure.ts'],
    });
  });

  it('selects as written without a reader, which is how the merge check calls it', () => {
    expect(pick(['packages/core/src/pure.ts'])).toEqual({
      run: ['packages/core/src/guard.test.ts <- packages/core/src/pure.ts'],
      narrowed: [],
      untested: [],
    });
  });

  it('narrows no import and no unreadable file: those select whatever the text says', () => {
    expect(pick(['packages/core/src/guard.fixture.ts'], { textOf }).run).toEqual([
      'packages/core/src/guard.test.ts <- packages/core/src/guard.fixture.ts',
    ]);
    expect(pick(['packages/core/src/gone.ts'], { textOf }).run).toEqual([
      'packages/core/src/guard.test.ts <- packages/core/src/gone.ts',
    ]);
  });

  it('lets a test named by its exact path select its reader, never one under a declared directory', () => {
    expect(pick(['packages/core/src/other.test.ts'], { textOf }).run).toEqual([
      'packages/core/src/guard.test.ts <- packages/core/src/other.test.ts',
      'packages/core/src/other.test.ts <- packages/core/src/other.test.ts',
    ]);
    const dirOnly = { ...guard, declares: ['packages/core/src/'] };
    const out = selectDirect(['packages/core/src/other.test.ts'], [dirOnly, other], {});
    expect(out.collections.flatMap((c) => c.files.map((f) => f.test))).toEqual([
      'packages/core/src/other.test.ts',
    ]);
  });

  it('refuses a test that narrows with no declaration to narrow', () => {
    const dir = mkdtempSync(join(tmpdir(), 'direct-when-'));
    try {
      mkdirSync(join(dir, 'packages/core/src'), { recursive: true });
      writeFileSync(join(dir, 'packages/core/src/lone.test.ts'), '// @direct-test-when x\n');
      expect(() => indexTests(dir, new Set(['packages/core/src/lone.test.ts']))).toThrow(
        /lone\.test\.ts:1: @direct-test-when narrows the test's @direct-test-of declarations, and it makes none/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a test reaches the files its own import.meta.glob patterns match, one hop like an import', () => {
  it('selects the test holding the glob for each matched file, braces expanded and `!` taken away', () => {
    expect(selected(['packages/web-v2/src/test/screens-a.tsx'])).toEqual({
      'web-v2': ['packages/web-v2/src/test/walk.test.tsx'],
    });
    expect(selected(['packages/web-v2/src/test/screens-b.ts'])).toEqual({
      'web-v2': ['packages/web-v2/src/test/walk.test.tsx'],
    });
    expect(selected(['packages/web-v2/src/test/aliased-x.tsx'])).toEqual({
      'web-v2': ['packages/web-v2/src/test/walk.test.tsx'],
    });
  });

  it('matches no file a negated pattern removes, nor one a commented-out glob names', () => {
    for (const path of [
      'packages/web-v2/src/test/screens-skip.tsx',
      'packages/web-v2/src/test/commented-1.tsx',
    ]) {
      expect(selected([path])).toEqual({});
      expect(selectDirect([path], tests).untested).toEqual([path]);
    }
  });

  it('does not run a test whose import holds the glob: that is a second hop', () => {
    expect(selected(['packages/web-v2/src/test/screens-a.tsx'])['web-v2']).not.toContain(
      'packages/web-v2/src/lib/loader.test.ts',
    );
  });
});

describe('the specifiers a module names', () => {
  it('reads static, dynamic, re-export and vi.mock specifiers, and none from a comment', () => {
    const text = [
      "import a from './a.js';",
      "import type { B } from '../b.js';",
      "export * from './c.js';",
      "const d = await import('./d.js');",
      "vi.mock('./e.js');",
      "import './f.css';",
      "// import g from './g.js';",
    ].join('\n');
    expect(specifiersOf(text)).toEqual([
      './a.js',
      '../b.js',
      './c.js',
      './f.css',
      './d.js',
      './e.js',
    ]);
  });

  it('reads the names a test takes from each, and the whole module where it cannot tell (ISS-2353)', () => {
    const text = [
      "import a, { type B, c as C } from './hub.js';",
      "let d: typeof import('./hub.js').d;",
      "({ e, f: g } = await import('./hub.js'));",
      "const { h } = await import('./other.js');",
      "await import('./other.js').then((m) => m);",
      "import * as ns from './star.js';",
    ].join('\n');
    expect(importedNamesOf(text)).toEqual(
      new Map([
        ['./hub.js', new Set(['e', 'f', 'd', 'B', 'c', 'default'])],
        ['./other.js', null],
        ['./star.js', null],
      ]),
    );
  });

  it('reads a barrel as its re-exports alone, and a star whose source moved as every name changed', () => {
    const touched = new Set(['s.ts']);
    const opts = {
      sourceOf: (spec) => spec.replace('./', ''),
      sourceTouched: (s) => touched.has(s),
    };
    const barrel = "export { a, b as B } from './a.ts';\nexport type { T } from './t.ts';\n";
    expect(reExportsOf(`${barrel}export const x = 1;\n`)).toBeNull();
    expect(barrelChange(`${barrel}export const x = 1;\n`, barrel, opts)).toBeUndefined();
    expect(barrelChange(barrel, "export { a, b } from './a.ts';\n", opts)).toEqual(
      new Set(['B', 'T', 'b']),
    );
    expect(
      barrelChange(
        `${barrel}export * from './s.ts';\n`,
        `${barrel}export * from './s.ts';\n`,
        opts,
      ),
    ).toBeNull();
  });
});

describe("the runner's direct tests are the touched modules' own", () => {
  it('maps a source file to its module path, and a crate root and a bin to the root', () => {
    expect(modulePathOf(['ledger', 'runs.rs'])).toBe('ledger::runs');
    expect(modulePathOf(['ledger', 'mod.rs'])).toBe('ledger');
    expect(modulePathOf(['lib.rs'])).toBe('');
    expect(modulePathOf(['main.rs'])).toBe('');
    expect(modulePathOf(['bin', 'tool.rs'])).toBe('');
  });

  it('selects by crate: source modules, touched test targets, and what it cannot place', () => {
    expect(
      runnerSelection([
        'packages/runner/crates/runner-core/src/ledger/runs.rs',
        'packages/runner/crates/runner-core/tests/wire.rs',
        'packages/runner/crates/runner-core/build.rs',
        'packages/runner/Cargo.toml',
      ]),
    ).toEqual([
      {
        crate: 'runner-core',
        modules: [
          { path: 'packages/runner/crates/runner-core/src/ledger/runs.rs', module: 'ledger::runs' },
        ],
        testTargets: [{ path: 'packages/runner/crates/runner-core/tests/wire.rs', target: 'wire' }],
        untested: ['packages/runner/crates/runner-core/build.rs'],
      },
    ]);
  });

  it("owns a module's inline tests and its tests files, never a child module's that has a file of its own", () => {
    const listed = listedTestNames(
      [
        'ledger::runs::tests::takes_a_run: test',
        'ledger::runs::tests::refuses_twice: test',
        'ledger::runs::cancel_tests::stops_on_cancel: test',
        'ledger::runs::state::tests::own_case: test',
        'ledger::tests::opens: test',
        'tests::root_case: test',
        'src/lib.rs - doc (line 3): test',
        '',
        '3 tests, 0 benchmarks',
      ].join('\n'),
    );
    const modules = fileModulesOf(knownFiles(root), 'runner-core');
    expect([...modules].sort()).toEqual([
      '',
      'ledger',
      'ledger::runs',
      'ledger::runs::cancel_tests',
      'ledger::runs::state',
    ]);
    expect(ownedTests(listed, 'ledger::runs', modules)).toEqual([
      'ledger::runs::tests::takes_a_run',
      'ledger::runs::tests::refuses_twice',
      'ledger::runs::cancel_tests::stops_on_cancel',
    ]);
    expect(ownedTests(listed, 'ledger::runs::cancel_tests', modules)).toEqual([
      'ledger::runs::cancel_tests::stops_on_cancel',
    ]);
    expect(ownedTests(listed, 'ledger::runs::state', modules)).toEqual([
      'ledger::runs::state::tests::own_case',
    ]);
    expect(ownedTests(listed, 'ledger', modules)).toEqual(['ledger::tests::opens']);
    expect(ownedTests(listed, '', modules)).toEqual(['tests::root_case']);
  });
});

describe('no count of touched files and no share of the suite widens the selection (REQ-36 BC-17)', () => {
  // A missed red widens the selection for its change kind, never the suite size (`rule-suite`), so
  // the selection of a set is exactly what its files select one by one, however many there are.
  const byCollection = (out) =>
    Object.fromEntries(out.collections.map((c) => [c.collection.name, c.files.map((f) => f.test)]));

  // Sizes past any plausible threshold (ISS-472 round 3): dev landings touch 16 to 55 files, and a
  // guard whose fixture stopped at 12 let a fallback above 12 stay green. A count- or share-keyed
  // fallback fires for every count past its threshold, so the largest count here catches any
  // threshold below it, and every count up to `EVERY` catches one that fires on a window.
  const COUNT = 1200;
  const EVERY = 80;
  const counts = [
    ...Array.from({ length: EVERY }, (_, i) => i + 1),
    ...[100, 128, 200, 256, 400, 512, 600, 800, 1000, 1024, COUNT - 1, COUNT],
  ];

  it('at every count, n touched files select exactly their n tests, past half the suite and short of all', () => {
    const collection = { name: '@forge/core' };
    const index = [
      ...Array.from({ length: COUNT }, (_, i) => ({
        path: `packages/core/src/s${i}.test.ts`,
        collection,
        reaches: new Set([`packages/core/src/s${i}.ts`]),
        declares: [],
      })),
      { path: 'packages/core/src/z.test.ts', collection, reaches: new Set(), declares: [] },
    ];
    for (const n of counts) {
      const touched = Array.from({ length: n }, (_, i) => `packages/core/src/s${i}.ts`);
      const out = selectDirect(touched, index);
      expect([n, byCollection(out), out.untested]).toEqual([
        n,
        { '@forge/core': touched.map((t) => t.replace(/\.ts$/, '.test.ts')) },
        [],
      ]);
    }
  });

  it("over a synthetic index of thousands of tests, any set's selection is the union of each file's own", () => {
    // Deterministic: a seeded generator, so a red names the same set on every run.
    let seed = 472;
    const rand = (n) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    const SOURCES = 900;
    const sources = Array.from({ length: SOURCES }, (_, i) => {
      const pkg = ['core', 'web-v2', 'contracts'][i % 3];
      return `packages/${pkg}/src/m${Math.floor(i / 30)}/f${i}.ts`;
    });
    const collections = Object.fromEntries(
      ['core', 'web-v2', 'contracts'].map((p) => [p, { name: p }]),
    );
    // Each test reaches one to four sources, a tenth declare a directory, and some sources are reached
    // by no test at all, so the untested report is exercised as well.
    const index = Array.from({ length: 2 * SOURCES }, (_, i) => {
      const pkg = ['core', 'web-v2', 'contracts'][i % 3];
      const reaches = new Set(
        Array.from({ length: 1 + rand(4) }, () => sources[rand(SOURCES - 60)]),
      );
      const declares = i % 10 === 0 ? [`packages/${pkg}/src/m${rand(28)}/`] : [];
      return {
        path: `packages/${pkg}/src/t${i}.test.ts`,
        collection: collections[pkg],
        reaches,
        declares,
      };
    });
    // Tests no touched file can reach: any one of them selected is the selection widened.
    for (const pkg of Object.keys(collections)) {
      for (let i = 0; i < 40; i++) {
        index.push({
          path: `packages/${pkg}/src/orphan${i}.test.ts`,
          collection: collections[pkg],
          reaches: new Set(),
          declares: [],
        });
      }
    }
    const sorted = (out) =>
      Object.fromEntries(
        Object.entries(byCollection(out))
          .map(([k, v]) => [k, [...v].sort()])
          .sort(([a], [b]) => a.localeCompare(b)),
      );
    const alone = new Map(sources.map((f) => [f, selectDirect([f], index)]));
    for (const size of [1, 2, 13, 20, 55, 100, 300, 450, 600, 899, SOURCES]) {
      const set =
        size === SOURCES
          ? sources
          : [...new Set(Array.from({ length: size }, () => sources[rand(SOURCES)]))];
      const union = {};
      const untested = new Set();
      for (const f of set) {
        for (const [name, list] of Object.entries(byCollection(alone.get(f)))) {
          union[name] = [...new Set([...(union[name] ?? []), ...list])];
        }
        for (const u of alone.get(f).untested) untested.add(u);
      }
      const got = selectDirect(set, index);
      const want = sorted({
        collections: Object.entries(union).map(([name, list]) => ({
          collection: { name },
          files: list.map((test) => ({ test })),
        })),
      });
      expect([size, sorted(got), [...got.untested].sort()]).toEqual([
        size,
        want,
        [...untested].sort(),
      ]);
      // No test reaching none of the set is selected, at any size, the whole set of sources included.
      const orphans = Object.values(byCollection(got))
        .flat()
        .filter((t) => t.includes('/orphan'));
      expect([size, orphans]).toEqual([size, []]);
    }
  });

  it("the selection of every set of the fixture's files is the union of each file's own", () => {
    const files = [
      'packages/core/src/issues/leaf.ts',
      'packages/core/src/issues/middle.ts',
      'packages/core/src/issues/top.test.ts',
      'packages/core/src/untested.ts',
      'packages/contracts/src/vocab.ts',
      'packages/web-v2/src/lib/format.ts',
      'scripts/lib/thing.mjs',
      '.github/workflows/ci.yml',
    ];
    const alone = new Map(files.map((f) => [f, byCollection(selectDirect([f], tests))]));
    for (let mask = 1; mask < 1 << files.length; mask++) {
      const set = files.filter((_, i) => mask & (1 << i));
      const union = {};
      for (const f of set) {
        for (const [name, list] of Object.entries(alone.get(f))) {
          union[name] = [...new Set([...(union[name] ?? []), ...list])].sort();
        }
      }
      const got = Object.fromEntries(
        Object.entries(byCollection(selectDirect(set, tests))).map(([k, v]) => [k, [...v].sort()]),
      );
      expect([set, got]).toEqual([set, union]);
    }
  });
});

describe('a tsconfig is read as JSON with comments, and an unreadable one is refused by name', () => {
  it('keeps a `/*` inside a string as text: `"@/*"` beside `"**/*.ts"` is no comment', () => {
    const text = '{ "paths": { "@/*": ["./src/*"] }, "include": ["**/*.ts"] /* note */ }';
    expect(JSON.parse(stripJsonComments(text))).toEqual({
      paths: { '@/*': ['./src/*'] },
      include: ['**/*.ts'],
    });
  });

  it("reads the web package's `@/*` alias from a tsconfig shaped like the repo's", () => {
    expect(tsPaths(root, 'packages/web-v2')).toContainEqual({
      alias: '@/*',
      target: 'packages/web-v2/src/*',
    });
  });

  it('throws naming the file, never an empty alias list, when the tsconfig cannot be parsed', () => {
    const bad = mkdtempSync(join(tmpdir(), 'direct-tests-bad-'));
    mkdirSync(join(bad, 'packages/web-v2'), { recursive: true });
    writeFileSync(join(bad, 'packages/web-v2/tsconfig.json'), '{ "compilerOptions": { "paths": ');
    try {
      expect(() => tsPaths(bad, 'packages/web-v2')).toThrow(/packages\/web-v2\/tsconfig\.json/);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }
  });
});

describe('an ordinary module selects only the tests taking a name its change reaches (ISS-2357)', () => {
  const M = 'packages/core/src/m.ts';
  const BASE = [
    "import { dep } from './dep.js';",
    'type Local = { n: number };',
    'const helper = (x: number) => x + dep;',
    'export function changed(n: number) {',
    '  return helper(n);',
    '}',
    'export function sibling(n: number) {',
    '  return n * 2;',
    '}',
    'export type Shape = { a: number };',
    'export function usesShape(s: Shape) {',
    '  return s.a;',
    '}',
    'export const KEY = "k";',
    'export const BUILT = Object.freeze({ k: 1 });',
    'export function local(l: Local) {',
    '  return l.n;',
    '}',
    '',
  ].join('\n');
  const TAKERS = {
    'packages/core/src/takes-changed.test.ts': "import { changed } from './m.js';\n",
    'packages/core/src/takes-sibling.test.ts': "import { sibling, KEY } from './m.js';\n",
    'packages/core/src/takes-shape.test.ts': "import { usesShape, type Shape } from './m.js';\n",
    'packages/core/src/whole-ns.test.ts': "import * as m from './m.js';\n",
    'packages/core/src/whole-mock.test.ts': "vi.mock('./m.js', () => ({}));\n",
    'packages/core/src/whole-dynamic.test.ts': "const m = await import('./m.js');\n",
    'packages/core/src/whole-side.test.ts': "import './m.js';\n",
  };
  const WHOLE = Object.keys(TAKERS).filter((t) => t.includes('/whole-'));
  let repo = '';
  let index = [];
  let known = new Set();

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'module-change-'));
    const files = {
      'packages/core/tsconfig.json': TSCONFIG,
      'packages/core/src/dep.ts': 'export const dep = 1;\n',
      [M]: BASE,
      ...TAKERS,
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid' };
    const git = (...args) =>
      spawnSync('git', args, {
        cwd: repo,
        env: { ...env, GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' },
      });
    git('init', '-q');
    git('add', ...Object.keys(files));
    git('commit', '-q', '-m', 'base');
    known = knownFiles(repo);
    index = indexTests(repo, known);
  });

  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  const pick = (head) => {
    writeFileSync(join(repo, M), head);
    const changes = changedNames(repo, 'HEAD', [{ path: M, change: 'changed' }], known);
    const out = selectDirect([M], index, { changes });
    const files = out.collections.flatMap((c) => c.files);
    return {
      names: changes.get(M).names,
      why: changes.get(M).why,
      run: files.map((f) => f.test).sort(),
      reasons: files.flatMap((f) => f.why ?? []),
      untested: out.untested,
    };
  };
  const swap = (from, to) => BASE.replace(from, to);

  it('a changed function selects its importer and the tests taking the module whole, never a test taking only a sibling', () => {
    const got = pick(swap('return helper(n);', 'return helper(n) + 1;'));
    expect(got.names).toEqual(new Set(['changed']));
    expect(got.run).toEqual(['packages/core/src/takes-changed.test.ts', ...WHOLE].sort());
    expect(got.reasons).toEqual([]);
  });

  it('a changed helper reaches the exported names using it; a reformat or a comment reaches none', () => {
    expect(pick(swap('x + dep', 'x - dep')).names).toEqual(new Set(['changed']));
    const reformatted = swap(
      'export function sibling(n: number) {\n  return n * 2;\n}',
      '/** doubled */\nexport function sibling(\n  n: number,\n) {\n  return n * 2;\n}',
    );
    const got = pick(reformatted);
    expect(got.names).toEqual(new Set());
    expect(got.run).toEqual([...WHOLE].sort());
  });

  it('a name added, removed or no longer exported is a changed name', () => {
    expect(pick(`${BASE}export const ADDED = 2;\n`).names).toEqual(new Set(['ADDED']));
    expect(pick(swap('export const KEY = "k";', 'const KEY = "k";')).names).toEqual(
      new Set(['KEY']),
    );
    expect(pick(swap('export const KEY = "k";\n', '')).run).toContain(
      'packages/core/src/takes-sibling.test.ts',
    );
  });

  it('a change no name owns selects every importer and says why beside each', () => {
    const cases = [
      [`${BASE}console.log(KEY);\n`, 'module-level code changed'],
      [swap("from './dep.js'", "from './dep.ts'"), 'an import changed'],
      [`${BASE}export default 1;\n`, 'its default export changed'],
      [swap('{ a: number }', '{ a: string }'), 'type Shape changed and usesShape uses it'],
      [swap('{ n: number }', '{ n: string }'), 'type Local changed and local uses it'],
      [swap('{ k: 1 }', '{ k: 2 }'), 'BUILT changed and runs code when the module loads'],
      [swap('return n * 2;', 'return n * (2;'), 'it does not parse'],
    ];
    for (const [head, why] of cases) {
      const got = pick(head);
      expect(got.names, why).toBeNull();
      expect(got.why).toBe(why);
      expect(got.run).toEqual(Object.keys(TAKERS).sort());
      expect(got.reasons).toContain(`every importer of ${M}: ${why}`);
    }
    const fresh = moduleChange(M, BASE, null, { sourceOf: (s) => s, sourceTouched: () => false });
    expect(fresh).toEqual({ names: null, why: 'the file is new' });
  });

  it('a change whose names no test takes is reported, never widened, and selects no empty collection', () => {
    const solo = index.filter((t) => !t.path.includes('/whole-'));
    writeFileSync(join(repo, M), `${BASE}export const ADDED = 2;\n`);
    const changes = changedNames(repo, 'HEAD', [{ path: M, change: 'changed' }], known);
    const out = selectDirect([M], solo, { changes });
    expect(out.collections).toEqual([]);
    expect(out.untested).toEqual([M]);
  });
});

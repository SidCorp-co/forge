// @direct-test-of packages/argument-tree/src/local-sink.ts
// @direct-test-of packages/argument-tree/scripts/bundle.mjs
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { m, ROOM, runContract, world } from './contract.js';
import { localOver } from './local-over.js';

runContract('local sink (SQLite)', async (w) => {
  const sink = localOver(w);
  return { port: sink, close: () => sink.close() };
});

// ISS-2400 c3: the file a release carries, alone in an empty folder outside any checkout.
const pkg = fileURLToPath(new URL('..', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'argtree-release-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const plainNode = (cwd: string, args: string[]) => {
  const { NODE_OPTIONS: _, ...env } = process.env;
  return spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8' });
};
let release: Promise<{ file: string; alone: string; build: string }> | undefined;
const released = () =>
  (release ??= (async () => {
    const build = mkdtempSync(join(scratch, 'build-'));
    const made = plainNode(pkg, [join(pkg, 'scripts/bundle.mjs'), build]);
    if (made.status !== 0) throw new Error(`the release build failed: ${made.stderr}`);
    const file = made.stdout.trim().split(' ')[0] ?? '';
    const alone = mkdtempSync(join(scratch, 'alone-'));
    copyFileSync(join(build, file), join(alone, file));
    return { file, alone, build };
  })());
// the bundle is built once here, on its own clock, so no contract test pays for it
beforeAll(() => released(), 120_000);
type Toolset = typeof import('../src/index.js');
const releasedLib = async () => {
  const r = await released();
  return (await import(pathToFileURL(join(r.alone, r.file)).href)) as Toolset;
};

runContract('the release file alone (local sink)', async (w) => {
  const lib = await releasedLib();
  const sink = localOver(w, ':memory:', lib.createLocalSink);
  return { port: sink, close: () => sink.close(), tools: lib.createToolset(sink) };
});

it('the release file is named by its version and its digest sits beside it', async () => {
  const r = await released();
  const { version } = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
  expect(r.file).toBe(`argument-tree-${version}.mjs`);
  const bytes = readFileSync(join(r.alone, r.file));
  const imports = [...bytes.toString('utf8').matchAll(/^import .* from ["']([^"']+)["'];?$|import\(["']([^"']+)["']\)/gm)];
  expect(imports.map((x) => x[1] ?? x[2]).filter((s) => !s?.startsWith('node:'))).toEqual([]);
  expect(readFileSync(join(r.build, `${r.file}.sha256`), 'utf8')).toBe(`${createHash('sha256').update(bytes).digest('hex')}  ${r.file}\n`);
});

it('the release file alone loads in plain Node and answers a door; the package as it stands does not load there', async () => {
  const r = await released();
  const ran = plainNode(r.alone, [
    '--input-type=module',
    '-e',
    `const lib = await import('./${r.file}');
     const tools = lib.createToolset(lib.createLocalSink({ path: ':memory:' }));
     const out = await tools.call({ conversation: '${ROOM}', actor: 'a' }, { door: 'nodes', payload: {} });
     console.log(JSON.stringify(out.ok ? 'ok' : out.refusals.map((x) => x.code)));`,
  ]);
  expect([ran.status, ran.stdout.trim(), ran.stderr.replace(/.*ExperimentalWarning.*\n?|.*--trace-warnings.*\n?/g, '')]).toEqual([0, '["TREE_ROOM_UNKNOWN"]', '']);
  const today = mkdtempSync(join(scratch, 'source-'));
  cpSync(join(pkg, 'src'), join(today, 'src'), { recursive: true });
  copyFileSync(join(pkg, 'package.json'), join(today, 'package.json'));
  const entry = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).exports['.'];
  const source = plainNode(today, ['--input-type=module', '-e', `await import('${entry}');`]);
  expect([source.status === 0, source.stderr]).toEqual([false, expect.stringContaining('ERR_MODULE_NOT_FOUND')]);
});

it('the local sink keeps its tree in the file: a second open reads what the first wrote', () => {
  const dir = mkdtempSync(join(tmpdir(), 'argtree-'));
  const path = join(dir, 'tree.sqlite');
  const w = world();
  const first = localOver(w, path);
  return first
    .place(
      { conversation: ROOM, actor: 'a' },
      { message: m(1), revision: 1, acts: [{ act: 'open', kind: 'question', statement: 'Whether the refund fix ships today' }] },
    )
    .then(async () => {
      first.close();
      const second = localOver({ rooms: [], people: [], messages: [] }, path);
      const nodes = await second.readNodes({ conversation: ROOM, actor: 'a' }, {});
      expect(nodes.ok && nodes.value.nodes.map((n) => n.statement)).toEqual(['Whether the refund fix ships today']);
      second.close();
    });
});

it('a read of more than 100 points says it was cut short and pages on with `after`', async () => {
  const sink = localOver(world());
  const call = { conversation: ROOM, actor: 'a' };
  for (let revision = 1; revision <= 101; revision++) {
    await sink.place(call, {
      message: m(1),
      revision,
      acts: [{ act: 'open', kind: 'question', statement: `Point number ${revision} of this case` }],
    });
  }
  const first = await sink.readNodes(call, {});
  if (!first.ok) throw new Error('the first page was refused');
  expect([first.value.capped, first.value.nodes.length]).toEqual([true, 100]);
  const rest = await sink.readNodes(call, { after: first.value.next ?? undefined });
  expect(rest.ok && [rest.value.capped, rest.value.nodes.length]).toEqual([false, 1]);
  sink.close();
});

// @direct-test-of packages/argument-tree/scripts/bundle.mjs
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import pkg from '../../package.json' with { type: 'json' };
import { argumentTreeReleaseRoutes } from './argument-tree-release-routes.js';

const BUNDLE = fileURLToPath(new URL('../../../argument-tree/scripts/bundle.mjs', import.meta.url));
const plainNode = (cwd: string, args: string[]) => {
  const { NODE_OPTIONS: _, ...env } = process.env;
  return spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8' });
};
const get = (path: string) => argumentTreeReleaseRoutes.request(`http://forge.test${path}`);
const scratch = mkdtempSync(join(tmpdir(), 'argtree-served-'));
let built = '';
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

beforeAll(() => {
  built = mkdtempSync(join(scratch, 'build-'));
  const made = plainNode(built, [BUNDLE, built]);
  if (made.status !== 0) throw new Error(`the release build failed: ${made.stderr}`);
});
afterEach(() => {
  delete process.env.ARGUMENT_TREE_DIR;
});

it("a release serves the toolset file named by Forge's own version, with its digest, and it runs alone in plain Node", async () => {
  process.env.ARGUMENT_TREE_DIR = built;
  const first = await get('/');
  expect(first.status, await first.clone().text()).toBe(200);
  const index = (await first.json()) as Record<string, string>;
  const file = `argument-tree-${pkg.version}.mjs`;
  expect(index).toMatchObject({ version: pkg.version, file, path: `/api/argument-tree/${file}` });
  const res = await get(`/${file}`);
  expect([res.status, res.headers.get('content-type')]).toEqual([
    200,
    'text/javascript; charset=utf-8',
  ]);
  const bytes = Buffer.from(await res.arrayBuffer());
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  expect(index.sha256).toBe(sha256);
  expect(await (await get(`/${file}.sha256`)).text()).toBe(`${sha256}  ${file}\n`);

  const alone = mkdtempSync(join(scratch, 'fetched-'));
  writeFileSync(join(alone, file), bytes);
  const ran = plainNode(alone, [
    '--input-type=module',
    '-e',
    `const lib = await import('./${file}');
     const tools = lib.createToolset(lib.createLocalSink({ path: ':memory:' }));
     const out = await tools.call({ conversation: '00000002-0000-4000-8000-000000000001', actor: 'a' }, { door: 'asks' });
     console.log(out.ok ? 'ok' : out.refusals[0].code);`,
  ]);
  expect([ran.status, ran.stdout.trim()]).toEqual([0, 'TREE_ROOM_UNKNOWN']);
});

it('another version, and a server built without the file, are refused by name', async () => {
  process.env.ARGUMENT_TREE_DIR = built;
  const other = await get('/argument-tree-0.0.1.mjs');
  expect([other.status, await other.text()]).toEqual([
    404,
    expect.stringContaining('ARGUMENT_TREE_VERSION_UNSERVED'),
  ]);
  process.env.ARGUMENT_TREE_DIR = mkdtempSync(join(scratch, 'empty-'));
  const none = await get('/');
  expect([none.status, await none.text()]).toEqual([
    404,
    expect.stringContaining('ARGUMENT_TREE_UNBUILT'),
  ]);
});

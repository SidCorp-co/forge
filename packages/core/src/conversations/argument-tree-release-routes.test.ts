import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import pkg from '../../package.json' with { type: 'json' };
import { argumentTreeReleaseRoutes } from './argument-tree-release-routes.js';

const plainNode = (cwd: string, args: string[]) => {
  const { NODE_OPTIONS: _, ...env } = process.env;
  return spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8' });
};
const get = (path: string) => argumentTreeReleaseRoutes.request(`http://forge.test${path}`);
const scratch = mkdtempSync(join(tmpdir(), 'argtree-served-'));
let built = '';
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// a stand-in for the built file: argument-tree's local-sink.test.ts proves the real one runs alone
beforeAll(() => {
  built = mkdtempSync(join(scratch, 'build-'));
  writeFileSync(
    join(built, `argument-tree-${pkg.version}.mjs`),
    "export const served = (door) => (door === 'asks' ? 'TREE_ROOM_UNKNOWN' : 'ok');\n",
  );
});
afterEach(() => {
  delete process.env.ARGUMENT_TREE_DIR;
});

it("a release serves the toolset file named by Forge's own version, with its digest, and the bytes served load alone in plain Node", async () => {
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
     console.log(lib.served('asks'));`,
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

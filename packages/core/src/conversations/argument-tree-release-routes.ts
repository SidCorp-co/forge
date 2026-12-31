// The argument tree toolset this release carries, by its version and sha256 (ISS-2400, REQ-144 BC-5).

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import pkg from '../../package.json' with { type: 'json' };
import { noQuery } from '../middleware/zod-validator.js';
import { requiresPublic } from '../permissions/index.js';

const IS_PUBLIC = requiresPublic(
  "the argument tree toolset is the same open-source file for every caller and carries no project's data",
);

export const argumentTreeDir = () =>
  process.env.ARGUMENT_TREE_DIR ||
  join(dirname(fileURLToPath(import.meta.url)), '../../../argument-tree/dist');

export const argumentTreeFile = (version: string = pkg.version) => `argument-tree-${version}.mjs`;

async function held(version: string) {
  const file = argumentTreeFile(version);
  const bytes = await readFile(join(argumentTreeDir(), file)).catch(() => null);
  if (!bytes) {
    throw new HTTPException(404, {
      message: `ARGUMENT_TREE_UNBUILT: this server runs Forge ${version} and holds no ${file} in ${argumentTreeDir()}: its image was built without \`pnpm --filter @forge/argument-tree build\`, or ARGUMENT_TREE_DIR names another folder.`,
      cause: { code: 'ARGUMENT_TREE_UNBUILT' },
    });
  }
  return { file, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

export const argumentTreeReleaseRoutes = new Hono();

argumentTreeReleaseRoutes.get('/', IS_PUBLIC, noQuery, async (c) => {
  const { file, sha256 } = await held(pkg.version);
  return c.json({
    version: pkg.version,
    file,
    path: `/api/argument-tree/${file}`,
    sha256,
    sha256Path: `/api/argument-tree/${file}.sha256`,
  });
});

argumentTreeReleaseRoutes.get('/:file', IS_PUBLIC, noQuery, async (c) => {
  const asked = c.req.param('file');
  const file = argumentTreeFile();
  if (asked !== file && asked !== `${file}.sha256`) {
    throw new HTTPException(404, {
      message: `ARGUMENT_TREE_VERSION_UNSERVED: ${asked} is not served here; this server runs Forge ${pkg.version} and serves ${file} and ${file}.sha256 (GET /api/argument-tree names both). Another version is served by a Forge running that version.`,
      cause: { code: 'ARGUMENT_TREE_VERSION_UNSERVED' },
    });
  }
  const { bytes, sha256 } = await held(pkg.version);
  c.header('cache-control', 'public, max-age=31536000, immutable');
  if (asked !== file) return c.text(`${sha256}  ${file}\n`);
  return c.body(new Uint8Array(bytes), 200, { 'content-type': 'text/javascript; charset=utf-8' });
});

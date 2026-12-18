// The renderers a render runs in a Forge Box's browser (ISS-1526), served by core itself: the box's
// headless Chrome loads no script from a CDN, so mermaid and Chart.js come from the npm packages
// core depends on, at `/api/render-libs/<file>`. Nothing here draws; it hands the standard builds out.

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Hono } from 'hono';
import { noQuery } from '../middleware/zod-validator.js';
import { requiresPublic } from '../permissions/index.js';

/** The renderer builds a render loads, by the file name the route serves them under. */
export const RENDER_LIBS = {
  'mermaid.min.js': { pkg: 'mermaid', file: 'dist/mermaid.min.js' },
  'chart.umd.js': { pkg: 'chart.js', file: 'dist/chart.umd.js' },
} as const;

export type RenderLibName = keyof typeof RENDER_LIBS;

/** Where the renderers are served, below the address of core. */
export const RENDER_LIBS_PATH = '/api/render-libs';

const require = createRequire(import.meta.url);
const cache = new Map<string, Promise<string>>();

/** The text of one renderer build, read once from the installed package. */
export function renderLibSource(name: RenderLibName): Promise<string> {
  let held = cache.get(name);
  if (!held) {
    const { pkg, file } = RENDER_LIBS[name];
    // a package's own root, found from its main entry: the packages' `exports` keep package.json out of reach
    const root = join(dirname(require.resolve(pkg)), '..');
    held = readFile(join(root, file), 'utf8');
    held.catch(() => cache.delete(name));
    cache.set(name, held);
  }
  return held;
}

export const renderLibRoutes = new Hono();

renderLibRoutes.get(
  '/render-libs/:name',
  requiresPublic(
    "the published mermaid and Chart.js builds a render's box page loads, the same for everyone; no row or secret",
  ),
  noQuery,
  async (c) => {
    const name = c.req.param('name');
    if (!Object.hasOwn(RENDER_LIBS, name)) {
      return c.json(
        {
          error: 'RENDER_LIB_UNKNOWN',
          detail: `no renderer ${name}; served: ${Object.keys(RENDER_LIBS).join(', ')}`,
        },
        404,
      );
    }
    let source: string;
    try {
      source = await renderLibSource(name as RenderLibName);
    } catch (e) {
      return c.json(
        {
          error: 'RENDER_LIB_MISSING',
          detail: `${name} is not in this build of core: ${(e as Error).message}`,
        },
        500,
      );
    }
    return c.body(source, 200, {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    });
  },
);

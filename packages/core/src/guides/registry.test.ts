// @direct-test-of packages/core/src/guides/
import { describe, expect, it } from 'vitest';
import { composeLayers } from '../assistant/prompt/layer.js';
import { METHOD_LAYERS } from '../assistant/prompt/layers.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { provideAssistantMethod } from './assistant-method-guide.js';
import {
  citedRoutes,
  contract,
  issueKeys,
  pluginCommands,
  unmountedRoutes,
} from './guide-lints.fixture.js';
import { getCodeGuide, listGuides } from './registry.js';
import { guideRoutes } from './routes.js';

// a served guide renders the cards of the doors it acts through (ISS-1251)
provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

// What the composition root hands in at boot, so that guide's routes are read as served.
provideAssistantMethod(composeLayers(METHOD_LAYERS));

const bodies = listGuides().flatMap(({ slug }) => {
  const guide = getCodeGuide(slug);
  return guide ? [{ slug, body: guide.body }] : [];
});

// ISS-1183: where every role starts, then the Product's, ahead of the rest of the index
describe('the guide index', () => {
  it('lists agent-setup first and product-role second, and serves product-role as markdown', async () => {
    expect(
      listGuides()
        .slice(0, 2)
        .map((g) => g.slug),
    ).toEqual(['agent-setup', 'product-role']);
    const res = await guideRoutes.request('/guides/product-role.md');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/markdown');
    expect(await res.text()).toBe(getCodeGuide('product-role')?.body);
  });

  // ISS-1307: the MCP calls the list guide:index, so a reader carrying that name onto REST asks for
  // guides/index.md; it reads the same slugs GET /api/guides lists, as a markdown body
  it.each(['/guides/index.md', '/guides/index'])('%s reads every served slug', async (path) => {
    const res = await guideRoutes.request(path);
    expect(res.status, `${path} is not served`).toBe(200);
    const body = path.endsWith('.md')
      ? await res.text()
      : ((await res.json()) as { guide: { body: string } }).guide.body;
    const listed = (await (await guideRoutes.request('/guides')).json()) as {
      guides: { slug: string; title: string }[];
    };
    for (const { slug, title } of listed.guides) {
      expect(body, `the index leaves out ${slug}`).toContain(`[${title}](${slug}.md)`);
    }
  });

  it('refuses a slug naming no guide, pointing at GET /api/guides besides the slugs', async () => {
    const res = await guideRoutes.request('/guides/no-such-guide.md');
    expect(res.status).toBe(404);
    const detail = await res.text();
    expect(detail).toContain('GET /api/guides');
    expect(detail).toContain('product-role');
  });
});

describe('the routes a guide cites', () => {
  it('reads a cited route out of a body, whatever stands in for its parameters', () => {
    expect(
      citedRoutes(
        'Move it with `POST /api/issues/:id/transition`, read `GET /api/issues/<key>?projectId=<uuid>` and `GET /api/guides/issue-flow.md`.',
      ),
    ).toEqual([
      { method: 'POST', path: '/api/issues/:id/transition' },
      { method: 'GET', path: '/api/issues/<key>' },
      { method: 'GET', path: '/api/guides/issue-flow' },
    ]);
  });

  it('refuses a route core does not mount, naming it, and passes one it does', () => {
    const planted =
      'Claim it with `POST /api/issues/:id/claim`, then `POST /api/issues/:id/merge`.';
    expect(unmountedRoutes(planted, contract.paths)).toEqual(['POST /api/issues/:id/claim']);
  });

  it('refuses a mounted path cited with a method it does not answer', () => {
    expect(unmountedRoutes('`DELETE /api/issues/:id/transition`', contract.paths)).toEqual([
      'DELETE /api/issues/:id/transition',
    ]);
  });

  it.each(bodies)('$slug cites only routes core mounts', ({ body }) => {
    expect(unmountedRoutes(body, contract.paths)).toEqual([]);
  });
});

describe('the method guides a pane follows', () => {
  // A dev pane's own core serves these two; the plugin CLI is built against another core's statuses
  // and records, so a step sending the reader to it is one its core may refuse (ISS-275).
  // ISS-1050 (REQ-79 BC-23): the cleanup run's audit method is one of them
  const METHODS = ['issue-flow', 'dispatch', 'qa'] as const;

  it('finds a plugin command written in a body', () => {
    expect(
      pluginCommands('Take it with `forge claim ISS-1`; `forge-runner api issues` reads it.'),
    ).toEqual(['forge claim ISS-1']);
  });

  it.each(METHODS)('%s is served and names no plugin command', async (slug) => {
    const res = await guideRoutes.request(`/guides/${slug}.md`);
    expect(res.status, `guide ${slug} is not served`).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/markdown');
    expect(pluginCommands(await res.text())).toEqual([]);
  });

  it.each(METHODS)('%s is listed in the index an agent reads first', async (slug) => {
    const res = await guideRoutes.request('/guides');
    const { guides } = (await res.json()) as { guides: { slug: string }[] };
    expect(guides.map((g) => g.slug)).toContain(slug);
  });
});

// R-30: a public guide cited Forge's own issue keys (ISS-54, ISS-1108, forge-plugin ISS-347), which
// no reader of another project can open and which go stale as the issues close.
describe('the prose a guide serves', () => {
  it('finds a key cited in prose and passes one given as a key example', () => {
    expect(issueKeys('folded into needs_info (ISS-54).')).toEqual(['ISS-54']);
    expect(issueKeys('resolves a display key such as `ISS-42` and answers')).toEqual([]);
  });

  it.each(bodies)('$slug cites no issue key', ({ body }) => {
    expect(issueKeys(body)).toEqual([]);
  });
});

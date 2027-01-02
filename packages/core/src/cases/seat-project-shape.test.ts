// @direct-test-of packages/contracts/src/cases.ts
// @direct-test-of packages/core/src/product-door/cases-tool.ts
// @direct-test-of packages/core/src/guides/served.ts
// FB-1744 c2: a peer seated by its short name was answered only `Invalid UUID`.
// ISS-2434: the cases.open card, read as served for its REST twin, showed the MCP body its route refuses.

import { openCaseRequestSchema } from '@forge/contracts/cases';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { doorNamed } from '../guides/served.js';
import { type CatalogDoor, cardText } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { errorHandler } from '../middleware/error.js';

const opened = vi.hoisted(() => ({ bodies: [] as unknown[] }));

vi.mock('../lib/authz.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/authz.js')>();
  const access = (projectId: string) => ({ projectId, role: 'member', grants: [] });
  return {
    ...real,
    loadProjectAccess: async (projectId: string) => access(projectId),
    effectiveProjectRole: async (_userId: string, projectId: string) => access(projectId),
  };
});
vi.mock('../middleware/auth.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../middleware/auth.js')>();
  return {
    ...real,
    requireAuth:
      () => async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
        c.set('userId', 'u1');
        c.set('agency', 'agent');
        await next();
      },
    assertEmailVerified: () => async (_c: unknown, next: () => Promise<void>) => next(),
  };
});

vi.mock('./service.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./service.js')>();
  return {
    ...real,
    openCase: async (_actor: unknown, _projectId: string, body: unknown) => {
      opened.bodies.push(body);
      return { ok: true, value: { id: 'c1' } };
    },
  };
});

const { caseRoutes } = await import('./routes.js');

const PROJECT = '00000000-0000-4000-8000-000000000001';

async function post(body: unknown) {
  const app = new Hono().route('/api', caseRoutes);
  app.onError(errorHandler as never);
  return app.request(`/api/projects/${PROJECT}/cases`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function open(body: Record<string, unknown>) {
  const res = await post({
    title: 'Who owns the export defect',
    as: 'master',
    message: 'The defect is in the mail project’s exporter.',
    ...body,
  });
  const answer = (await res.json()) as { detail?: string };
  return { status: res.status, text: answer.detail ?? '' };
}

const SAID = [
  'GET /api/projects/<id>/ecosystems',
  'peers[].project.id',
  'HANDOFF_NOT_LINKED',
  'POST /api/ecosystems/<ecosystem>/invitations',
];

it('the cases.open card says where a peer master’s project id is read, and what to do unlisted', () => {
  const door = servedDoorCatalog().doors.find((d) => d.id === 'cases.open') as CatalogDoor;
  const text = cardText(door).replace(/\s+/g, ' ');
  for (const said of SAID) expect(text).toContain(said);
});

describe('a seat naming its project by a short name is refused naming where the id is read', () => {
  it.each([
    ['a seat', { seats: [{ role: 'peer_master', projectId: 'sidcorp-mail' }] }],
    ['the seat it waits on', { waitOn: { role: 'peer_master', projectId: 'sidcorp-mail' } }],
  ])('%s', async (_where, body) => {
    const r = await open(body);
    expect(r.status).toBe(400);
    for (const said of ['"sidcorp-mail" is no project id', ...SAID]) {
      expect(r.text).toContain(said);
    }
  });
});

describe('the cases.open card shows each door a body that door takes (ISS-2434)', () => {
  const REST = 'POST /api/projects/:id/cases';
  const filled = (json: string) => JSON.parse(json.replace(/"<[^>"]+>"/g, `"${PROJECT}"`));

  it('the example served for the REST door is accepted by that route as is', async () => {
    const door = doorNamed(servedDoorCatalog(), REST) as CatalogDoor;
    const page = cardText(door, 1);
    const block =
      page.match(/Example over REST[^\n]*:\n\n```json\n([\s\S]*?)\n```/) ??
      page.match(/Example[^\n]*:\n\n```json\n([\s\S]*?)\n```/);
    const shown = filled(block?.[1] ?? '{}');
    opened.bodies.length = 0;
    const res = await post(shown);
    expect(res.status, await res.clone().text()).toBe(201);
    expect(opened.bodies).toEqual([shown]);
  });

  it('the MCP example keeps projectId, and each example fits its own input', () => {
    const card = (servedDoorCatalog().doors.find((d) => d.id === 'cases.open') as CatalogDoor).card;
    expect(card?.example).toHaveProperty('projectId');
    expect(card?.restExample).not.toHaveProperty('projectId');
    const { projectId: _, ...mcpBody } = card?.example ?? {};
    expect(openCaseRequestSchema.strict().safeParse(card?.restExample).error).toBeUndefined();
    expect(openCaseRequestSchema.strict().safeParse(mcpBody).error).toBeUndefined();
  });
});

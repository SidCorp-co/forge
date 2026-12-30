// @direct-test-of packages/contracts/src/cases.ts
// @direct-test-of packages/core/src/product-door/cases-tool.ts
// FB-1744 c2 (ISS-2285): a master seating another project's master named it by its short name and
// was answered only `Invalid UUID`. The refusal now says where that id is read and what to do when
// the project is not listed there, at each path a seat's project takes when a case is opened.

import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { type CatalogDoor, cardText } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { errorHandler } from '../middleware/error.js';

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
        await next();
      },
    assertEmailVerified: () => async (_c: unknown, next: () => Promise<void>) => next(),
  };
});

const { caseRoutes } = await import('./routes.js');

const PROJECT = '00000000-0000-4000-8000-000000000001';

async function open(body: Record<string, unknown>) {
  const app = new Hono().route('/api', caseRoutes);
  app.onError(errorHandler as never);
  const res = await app.request(`/api/projects/${PROJECT}/cases`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Who owns the export defect',
      as: 'master',
      message: 'The defect is in the mail project’s exporter.',
      ...body,
    }),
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

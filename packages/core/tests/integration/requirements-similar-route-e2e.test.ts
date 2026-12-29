// @direct-test-of packages/core/src/requirements/routes.ts
// @direct-test-of packages/core/src/lib/reads-sent-as-post.ts
// ISS-2372: a box credential reads the requirement nearest a wish over REST, as the MCP action does;
// the provider is a word-bag stand-in, so the nearest is the one sharing the wish's words.

import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { db } from '../../src/db/client.js';
import { api, type Body } from '../helpers/api.js';
import { requirement, type World, world } from '../helpers/forecast-world.js';

const DIM = 1536;

function wordBag(text: string): number[] {
  const v = new Array<number>(DIM).fill(0);
  for (const w of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    let h = 7;
    for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) % DIM;
    v[h] = (v[h] ?? 0) + 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

const provider = vi.hoisted(() => ({ configured: true }));

vi.mock('../../src/integrations/llm/embeddings.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  embeddingsConfigured: () => provider.configured,
  embedWithModel: async (_scope: unknown, text: string) => ({
    vector: wordBag(text),
    model: 'word-bag',
  }),
}));

async function headed(w: World, title: string): Promise<string> {
  const made = await requirement(w, title);
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, async (tx) => {
    await tx.execute(sql`
      INSERT INTO requirement_revisions
        (requirement_id, revision, state, spec, reason, author_id, author_agency, decided_by, decided_at)
      VALUES (${made.id}, 1, 'current', '{}'::jsonb, 'first cut', ${w.userId}, 'human', ${w.userId}, now())
    `);
    await tx.execute(
      sql`UPDATE requirements SET current_revision = 1, status = 'agreed' WHERE id = ${made.id}`,
    );
  });
  const { embedRequirementHead } = await import('../../src/requirements/embeddings.js');
  expect(await embedRequirementHead(made.id)).toBe('embedded');
  return made.key;
}

async function viaMcp(token: string, args: Record<string, unknown>): Promise<Body> {
  const res = await api(
    token,
    'POST',
    '/mcp',
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'forge_requirements', arguments: { action: 'similar', ...args } },
    },
    { accept: 'application/json, text/event-stream' },
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const result = (res.body as { result: { content: { text: string }[]; isError?: boolean } })
    .result;
  expect(result.isError ?? false, result.content[0]?.text).toBe(false);
  return JSON.parse(result.content[0]?.text ?? '{}') as Body;
}

describe('POST /api/projects/:id/requirements/similar', () => {
  let w: World;
  let box = '';
  let reorder = '';
  const path = () => `/api/projects/${w.projectId}/requirements/similar`;
  const wish = 'customers reorder a past order in one tap';

  beforeAll(async () => {
    w = await world();
    box = (
      await mintPat({
        permissions: ['projects:read'],
        userId: w.userId,
        name: 'box',
        deviceId: w.deviceId,
        projectIds: [w.projectId],
      })
    ).plaintext;
    reorder = await headed(w, 'Customers reorder a past order in one tap');
    await headed(w, 'Invoices export to CSV for the accountant');
  }, 180_000);

  it('answers the nearest requirement for a wish that matches one, as the MCP action does', async () => {
    const res = await api(box, 'POST', path(), { text: wish });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe('ok');
    const [first, second] = res.body.hits as Body[];
    expect(first).toMatchObject({ key: reorder, revision: 1 });
    expect(Number(first?.similarity)).toBeGreaterThan(Number(second?.similarity ?? -1));
    expect(res.body).toEqual(await viaMcp(box, { projectId: w.projectId, text: wish }));
  });

  it('says provider_not_configured by name, never an empty list read as none similar', async () => {
    provider.configured = false;
    try {
      const res = await api(box, 'POST', path(), { text: wish });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'provider_not_configured' });
      expect(res.body).not.toHaveProperty('hits');
    } finally {
      provider.configured = true;
    }
  });

  it('refuses a body with no text, naming the shape', async () => {
    const res = await api(box, 'POST', path(), { wish });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(/\{ text \}/);
  });

  it('refuses a caller who cannot read the project', async () => {
    const other = await world();
    const stranger = (
      await mintPat({
        permissions: ['projects:read'],
        userId: other.userId,
        name: 'stranger',
        projectIds: [other.projectId],
      })
    ).plaintext;
    const res = await api(stranger, 'POST', path(), { text: wish });
    expect([403, 404]).toContain(res.status);
  });
});

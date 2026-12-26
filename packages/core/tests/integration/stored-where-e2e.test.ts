/**
 * ISS-2092 criterion 16, against real Postgres: where a variable, secret or testing credential is
 * stored, looked up across every project the caller can read. HPHOME_PROD_ADMIN_PASSWORD planted in
 * project A is found by a lookup made from project B, over REST and over the MCP verb
 * `config.stored_where`; project C, which the caller cannot read, holds the same name and is never
 * searched or named; a token fenced to B searches B alone and says so; no value, and no fingerprint,
 * ever appears in an answer.
 *
 * @direct-test-of packages/core/src/project-config/stored-where.ts
 * @direct-test-of packages/core/src/project-config/variables-routes.ts
 * @direct-test-of packages/core/src/project-config/tool.ts
 */

import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';

const VALUE_A = 'Hp-H0me-Adm1n-Pr0d-Secret';
const VALUE_C = 'C-0nly-H1dden-Pr0d-Secret';
const NAME = 'HPHOME_PROD_ADMIN_PASSWORD';

type Body = Record<string, unknown>;
interface Hit {
  kind: string;
  name: string;
  project: { id: string; slug: string };
  here: boolean;
  whole: boolean;
}
interface Answer {
  found: Hit[];
  searched: { projects: number; fenced: boolean };
  says: string;
}

const w = { userId: '', a: '', b: '', c: '', session: '' };

async function plant(token: string, projectId: string, key: string, value: string) {
  const res = await api(token, 'POST', `/api/projects/${projectId}/variables`, {
    key,
    value,
    environment: null,
    type: 'secret',
    protected: false,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

const lookup = (token: string, from: string, q: string) =>
  api(token, 'GET', `/api/projects/${from}/variables/stored-where?q=${encodeURIComponent(q)}`);

const pat = async (projectIds: string[] | null) =>
  (
    await mintPat({
      permissions: ['*'],
      userId: w.userId,
      name: `stored-where-${randomBytes(4).toString('hex')}`,
      projectIds,
    })
  ).plaintext;

async function mcpLookup(token: string, args: Body) {
  const res = await api(
    token,
    'POST',
    '/mcp',
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'forge_call', arguments: { action: 'config.stored_where', args } },
    },
    { accept: 'application/json, text/event-stream' },
  );
  const raw = JSON.stringify(res.body);
  const text = (res.body as { result?: { content?: { text?: string }[] } }).result?.content?.[0]
    ?.text;
  return { raw, body: JSON.parse(text ?? '{}') as Answer };
}

/** No value, no fingerprint and nothing of project C in an answer, whatever its shape. */
function leaksNothing(raw: string) {
  expect(raw).not.toContain(VALUE_A);
  expect(raw).not.toContain(VALUE_C);
  expect(raw).not.toContain(w.c);
  expect(raw).not.toMatch(/fingerprint/i);
}

beforeEach(async () => {
  await truncateAll();
  w.userId = (await createTestUser({ verified: true })).id;
  w.a = (await createTestProject(w.userId)).id;
  w.b = (await createTestProject(w.userId)).id;
  await addProjectMember(w.a, w.userId, 'admin');
  await addProjectMember(w.b, w.userId, 'admin');
  const strangerId = (await createTestUser({ verified: true })).id;
  w.c = (await createTestProject(strangerId)).id;
  await addProjectMember(w.c, strangerId, 'admin');
  w.session = await userToken(w.userId);
  await plant(w.session, w.a, NAME, VALUE_A);
  await plant(await userToken(strangerId), w.c, NAME, VALUE_C);
});

describe('where is X stored, across the projects the caller reads (ISS-2092 c16)', () => {
  it('finds the credential project A holds from project B, never project C, never a value', async () => {
    const res = await lookup(w.session, w.b, 'HP HOME admin password');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const answer = res.body as unknown as Answer;
    expect(answer.found.map((h) => [h.project.id, h.name, h.here, h.whole])).toEqual([
      [w.a, NAME, false, true],
    ]);
    expect(answer.searched).toEqual({ projects: 2, fenced: false });
    expect(answer.says).toContain('not the project you asked from');
    leaksNothing(JSON.stringify(res.body));
    // the one-project list an agent searched first names the lookup before it says missing
    const listed = await api(w.session, 'GET', `/api/projects/${w.b}/variables`);
    expect((listed.body as { says: string }).says).toContain(
      `/api/projects/${w.b}/variables/stored-where?q=`,
    );
  });

  it('answers the same over the MCP verb config.stored_where', async () => {
    const { raw, body } = await mcpLookup(await pat(null), {
      projectId: w.b,
      query: NAME,
    });
    expect(
      body.found?.map((h) => [h.project.id, h.name]),
      raw,
    ).toEqual([[w.a, NAME]]);
    leaksNothing(raw);
  });

  it('searches only the fence of a token fenced to B, and says a miss there is not missing', async () => {
    const fenced = await pat([w.b]);
    const res = await lookup(fenced, w.b, 'HP HOME admin password');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const answer = res.body as unknown as Answer;
    expect(answer.found).toEqual([]);
    expect(answer.searched).toEqual({ projects: 1, fenced: true });
    expect(answer.says).toContain('fenced');
    const mcp = await mcpLookup(fenced, { projectId: w.b, query: NAME });
    expect(mcp.body.found, mcp.raw).toEqual([]);
    leaksNothing(JSON.stringify(res.body) + mcp.raw);
  });

  it('refuses a lookup made from a project the caller cannot read, and a query of no words', async () => {
    const outside = await lookup(w.session, w.c, NAME);
    expect(outside.status).toBe(403);
    leaksNothing(JSON.stringify(outside.body).replaceAll(w.c, ''));
    const empty = await lookup(w.session, w.b, 'x');
    expect(empty.status).toBe(400);
    const filler = await lookup(w.session, w.b, 'where is it stored');
    expect((filler.body as unknown as Answer).found).toEqual([]);
    expect((filler.body as unknown as Answer).says).toContain('named no stored thing');
  });
});

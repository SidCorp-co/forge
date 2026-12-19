/**
 * The machine history pages to its oldest row (ISS-1960 c6): `before` takes the `nextCursor` of the
 * page before, rows sharing one instant are neither repeated nor skipped, a log result reads whole
 * and a credential-shaped line in it is masked.
 *
 * @direct-test-of packages/core/src/servers/commands.ts
 * @direct-test-of packages/core/src/servers/routes.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, type Body, userToken } from '../helpers/api.js';
import { createTestProject, createTestUser, rows } from '../helpers/factories.js';

const server = `dev-k8s-${randomUUID().slice(0, 6).replace(/[0-9]/g, 'x')}`;
let projectId: string;
let owner: string;
const COUNT = 250;

const page = (query: string) =>
  api(owner, 'GET', `/api/projects/${projectId}/servers/commands?server=${server}&${query}`);
const ids = (body: Body) => (body.commands as { id: string }[]).map((c) => c.id);

beforeAll(async () => {
  const user = await createTestUser({ verified: true });
  projectId = (await createTestProject(user.id)).id;
  owner = await userToken(user.id);
  // three rows to an instant: the cursor must break the tie by id, at microsecond precision
  await rows(sql`
    INSERT INTO server_commands (project_id, server_name, environment, action, params, state, mode, result, created_at)
    SELECT ${projectId}, ${server}, 'dev', 'logs', '{}'::jsonb, 'succeeded', 'immediate',
      CASE WHEN i = 1 THEN E'GET /health 200 3ms\nretry postgres://app:Fk12Secret987@db:5432/main\nlistening on 0.0.0.0:8080' ELSE 'ok' END,
      now() - ((i / 3) * interval '1 second') - ((i % 3) * interval '137 microseconds')
    FROM generate_series(1, ${COUNT}) AS i
    RETURNING id`);
}, 120_000);

describe('the history pages to the end', () => {
  it('reads all 250 rows once each by following nextCursor', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await page(`limit=100${cursor ? `&before=${cursor}` : ''}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      seen.push(...ids(res.body));
      cursor = (res.body.nextCursor as string | null) ?? null;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(COUNT);
    expect(new Set(seen).size).toBe(COUNT);
  });

  it('a last page has no cursor, and a before no cursor of this door is refused by name', async () => {
    const all = await page('limit=200');
    expect(all.body.nextCursor).toBeTruthy();
    const bad = await page('before=aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toContain('SERVER_COMMAND_CURSOR');
  });

  it('a log result reads whole and a line with a credential is masked as a whole', async () => {
    const res = await page('limit=200');
    const text = (res.body.commands as { result: string }[])
      .map((c) => c.result)
      .find((r) => r.includes('health'));
    expect(text).toBe(
      'GET /health 200 3ms\n[withheld: logs result, secret-shaped]\nlistening on 0.0.0.0:8080',
    );
  });
});

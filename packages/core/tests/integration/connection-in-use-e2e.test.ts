// @direct-test-of packages/core/src/integration-door/connection-routes.ts
// ISS-1447 (ISS-2289 c1, c2): deleting a connection answered ok and left its project bindings
// active, pointing at nothing. A delete while an active binding uses it is refused CONNECTION_IN_USE
// naming each binding, the connection stays active, and once every binding is off the same delete
// goes through.
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, type Body, userToken } from '../helpers/api.js';
import { createTestProject, createTestUser, rows } from '../helpers/factories.js';

const w = { owner: '', token: '', connection: '', binding: '', project: '' };

beforeAll(async () => {
  const owner = await createTestUser({ verified: true });
  w.owner = owner.id;
  w.token = await userToken(owner.id);
  w.project = (await createTestProject(owner.id, { name: 'Canawan API' })).id;
  w.connection = randomUUID();
  w.binding = randomUUID();
  await db.execute(sql`
    INSERT INTO integration_connections (id, owner_type, owner_id, provider, active)
    VALUES (${w.connection}, 'user', ${w.owner}, 'gitlab', true)
  `);
  await db.execute(sql`
    INSERT INTO integration_bindings (id, connection_id, project_id, provider, role, active, config)
    VALUES (${w.binding}, ${w.connection}, ${w.project}, 'gitlab', 'source', true,
            ${JSON.stringify({ repository: 'acme/canawan-api' })}::jsonb)
  `);
});

const active = async () =>
  (
    await rows<{ active: boolean }>(
      sql`SELECT active FROM integration_connections WHERE id = ${w.connection}`,
    )
  )[0]?.active;

describe('deleting a connection an active binding uses (ISS-1447)', () => {
  it('is refused CONNECTION_IN_USE naming the binding, and the connection stays active', async () => {
    const res = await api(w.token, 'DELETE', `/api/integration-connections/${w.connection}`);
    expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
    const refusal = (res.body.error as { refusals: { code: string; detail: string }[] })
      .refusals[0];
    expect(refusal?.code).toBe('CONNECTION_IN_USE');
    expect(refusal?.detail).toContain(`binding ${w.binding} on Canawan API`);
    expect(refusal?.detail).toContain('DELETE /api/projects/:id/bindings/:bindingId');
    expect(await active()).toBe(true);
  });

  it('goes through once every binding it fed is switched off', async () => {
    await db.execute(sql`UPDATE integration_bindings SET active = false WHERE id = ${w.binding}`);
    const res = await api(w.token, 'DELETE', `/api/integration-connections/${w.connection}`);
    expect(res.status, JSON.stringify(res.body as Body)).toBe(200);
    expect(await active()).toBe(false);
  });
});

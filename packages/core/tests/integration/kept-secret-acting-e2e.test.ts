/**
 * @direct-test-of packages/core/drizzle/migrations/0780_a_kept_secret_is_an_ordinary_project_secret_an_agent_can_use.sql
 * @direct-test-of packages/core/src/project-config/acting-secret-door.ts
 * @direct-test-of packages/core/drizzle/migrations/0791_a_project_secret_is_a_sensitive_value_in_the_one_variables_store.sql
 */

import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { encryptSecret } from '../../src/integrations/index.js';
import { api } from '../helpers/api.js';
import {
  codeOf,
  declaredRun,
  seedDeclaredRunWorld,
  world,
} from '../helpers/declared-run-secrets-world.js';
import { createTestIssue, rows } from '../helpers/factories.js';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

const NAME = 'user-id-user-credential-ddc186';
const VALUE = 'kept-from-a-room-Zq8vN3pL5tR2wX7yK4mB';
const MIGRATIONS = [
  '0780_a_kept_secret_is_an_ordinary_project_secret_an_agent_can_use',
  '0791_a_project_secret_is_a_sensitive_value_in_the_one_variables_store',
  '0972_a_stored_value_is_secret_or_it_is_not',
].map((tag) => new URL(`../../drizzle/migrations/${tag}.sql`, import.meta.url));

const door = (token: string, scope: string, run?: string) =>
  api(
    token,
    'GET',
    `/api/projects/${world.projectId}/acting-secrets/${scope}/${NAME}${run ? `?run=${run}` : ''}`,
  );

/** The two tables as they stood before 0972, so the older migrations replay in the order they ran. */
const BEFORE_0972 = [
  'ALTER TABLE project_variables ADD COLUMN type text',
  "UPDATE project_variables SET type = CASE WHEN secret THEN 'secret' ELSE 'plain' END",
  'ALTER TABLE project_variables DROP CONSTRAINT project_variables_secret_scope_chk',
  'ALTER TABLE project_variables DROP COLUMN secret',
  "ALTER TABLE project_variables ADD CONSTRAINT project_variables_type_chk CHECK (type IN ('plain', 'secret', 'file'))",
  'ALTER TABLE project_variable_proposals ADD COLUMN type text',
  'ALTER TABLE project_variable_proposals DROP COLUMN secret',
];

async function runMigration(): Promise<void> {
  for (const statement of BEFORE_0972) await db.execute(sql.raw(statement));
  for (const file of MIGRATIONS) {
    for (const statement of readFileSync(file, 'utf8').split('--> statement-breakpoint')) {
      await db.execute(sql.raw(statement));
    }
  }
}

beforeEach(async () => {
  await seedDeclaredRunWorld();
  await db.execute(
    sql`INSERT INTO project_secrets (project_id, scope, name, value_enc)
         VALUES (${world.projectId}::uuid, 'kept', ${NAME}, ${encryptSecret(VALUE)})`,
  );
  await ensureMasterSession({ deviceId: world.box, projectId: world.projectId, name: 'master' });
});

describe('a secret kept from a room is usable at the acting door after 0780', () => {
  it('is refused by name before, and read by the master after, with the read recorded', async () => {
    const before = await door(world.boxToken, 'kept');
    expect(before.status, JSON.stringify(before.body)).toBe(404);
    expect(codeOf(before.body)).toBe('ACTING_SECRET_NOT_DECLARED');

    await runMigration();

    const after = await door(world.boxToken, 'room');
    expect(after.status, JSON.stringify(after.body)).toBe(200);
    expect(after.body).toMatchObject({
      secret: `secret://room/${NAME}`,
      value: VALUE,
      reader: { kind: 'master' },
    });
    const reads = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM project_variable_events
           WHERE project_id = ${world.projectId}::uuid AND act = 'delivered' AND key = ${`secret://room/${NAME}`}`,
    );
    expect(reads[0]?.n).toBe(1);
    expect((await door(world.boxToken, 'kept')).status).toBe(404);
    const held = await rows<{ scope: string }>(
      sql`SELECT scope FROM project_secrets WHERE project_id = ${world.projectId}::uuid AND name = ${NAME}`,
    );
    expect(held).toEqual([{ scope: 'room' }]);
    // and 0791 holds it as the one sensitive variable of its new ref, none left under the old one (the world's own test secret is another name)
    const variables = await rows<{ key: string }>(
      sql`SELECT key FROM project_variables WHERE project_id = ${world.projectId}::uuid AND secret AND key LIKE ${`secret://%/${NAME}`}`,
    );
    expect(variables).toEqual([{ key: `secret://room/${NAME}` }]);
  });

  it('is read by a declared run over an issue of the project', async () => {
    await runMigration();
    await createTestIssue(world.projectId, world.ownerId, 81, {
      status: 'in_progress',
      createdAt: new Date(),
    });
    const run = await declaredRun(world.projectId, 81, { openedAt: 'in_progress' });
    const res = await door(world.boxToken, 'room', run.boxRunId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ value: VALUE, reader: { kind: 'run' } });
  });
});

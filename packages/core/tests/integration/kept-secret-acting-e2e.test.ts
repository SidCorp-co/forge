/**
 * ISS-2125, criterion 2: a credential a person handed over in a room and ISS-1372 kept under scope
 * `kept` is read and used by the project's master and its declared runs at the acting door once
 * migration 0780 has moved it. Before it, the door refuses the kept ref `ACTING_SECRET_NOT_DECLARED`
 * (the red that put the secret out of use after ISS-2119); after it, the same name under `room`
 * answers the stored value, each read recorded. The migration's own SQL runs over the live schema.
 *
 * @direct-test-of packages/core/drizzle/migrations/0780_a_kept_secret_is_an_ordinary_project_secret_an_agent_can_use.sql
 * @direct-test-of packages/core/src/project-config/acting-secret-door.ts
 */

import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { api, userToken } from '../helpers/api.js';
import {
  codeOf,
  declaredRun,
  ok,
  seedDeclaredRunWorld,
  world,
} from '../helpers/declared-run-secrets-world.js';
import { createTestIssue, rows } from '../helpers/factories.js';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

const NAME = 'user-id-user-credential-ddc186';
const VALUE = 'kept-from-a-room-Zq8vN3pL5tR2wX7yK4mB';
const MIGRATION = new URL(
  '../../drizzle/migrations/0780_a_kept_secret_is_an_ordinary_project_secret_an_agent_can_use.sql',
  import.meta.url,
);

const door = (token: string, scope: string, run?: string) =>
  api(
    token,
    'GET',
    `/api/projects/${world.projectId}/acting-secrets/${scope}/${NAME}${run ? `?run=${run}` : ''}`,
  );

async function runMigration(): Promise<void> {
  for (const statement of readFileSync(MIGRATION, 'utf8').split('--> statement-breakpoint')) {
    await db.execute(sql.raw(statement));
  }
}

beforeEach(async () => {
  await seedDeclaredRunWorld();
  const token = await userToken(world.ownerId);
  await ok(
    api(token, 'PUT', `/api/projects/${world.projectId}/secrets/kept/${NAME}`, { value: VALUE }),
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
    // the old ref names nothing now, and nothing was deleted: one row, the value intact
    expect((await door(world.boxToken, 'kept')).status).toBe(404);
    const held = await rows<{ scope: string }>(
      sql`SELECT scope FROM project_secrets WHERE project_id = ${world.projectId}::uuid AND name = ${NAME}`,
    );
    expect(held).toEqual([{ scope: 'room' }]);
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

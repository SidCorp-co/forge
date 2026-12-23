/**
 * Migration 0780, run by drizzle's own migrator over the rows a deploy can find (ISS-2125): every
 * `project_secrets` row of scope `kept` becomes an ordinary secret of scope `room`, its name and value
 * kept, declared for the master and runs in its project's document, no row deleted, a NOTICE per
 * project. A project that already holds the target name, holds no document or would pass 50 acting
 * secrets aborts the deploy naming it. Planted red by running the migrator with the scope UPDATE
 * removed: the rows stayed in `kept`.
 *
 * @direct-test-of packages/core/drizzle/migrations/0780_a_kept_secret_is_an_ordinary_project_secret_an_agent_can_use.sql
 */

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  groundBefore,
  type MigrationDb,
  type MigrationGround,
} from '../helpers/migration-ground.js';

const TAG = '0780_a_kept_secret_is_an_ordinary_project_secret_an_agent_can_use';

let ground: MigrationGround;
let m: MigrationDb;
let userId: string;
let orgId: string;

beforeAll(async () => {
  ground = await groundBefore(TAG);
}, 120_000);

afterAll(async () => {
  await ground.drop();
});

beforeEach(async () => {
  m = await ground.fresh();
  userId = randomUUID();
  orgId = randomUUID();
  await m.sql`INSERT INTO users (id, email, password_hash, kind) VALUES (${userId}, ${`${userId}@forge.test`}, '!x', 'human')`;
  await m.sql`INSERT INTO organizations (id, slug, name, is_personal, created_by) VALUES (${orgId}, ${`org-${orgId.slice(0, 8)}`}, 'Org', false, ${userId})`;
});

afterEach(async () => {
  await m.drop();
});

async function project(document: Record<string, unknown> | null = {}): Promise<string> {
  const id = randomUUID();
  await m.sql`INSERT INTO projects (id, slug, name, org_id, created_by) VALUES (${id}, ${`p-${id.slice(0, 8)}`}, 'P', ${orgId}, ${userId})`;
  if (document) {
    await m.sql`INSERT INTO project_config_documents (project_id, revision, document, updated_by) VALUES (${id}, 3, ${m.sql.json(document as never)}, ${userId})`;
  }
  return id;
}

async function secret(projectId: string, scope: string, name: string, value: string) {
  await m.sql`INSERT INTO project_secrets (project_id, scope, name, value_enc) VALUES (${projectId}, ${scope}, ${name}, ${Buffer.from(value)})`;
}

/** A kept credential as ISS-1372 left one: its value and the audit row that says it was pending. */
async function kept(projectId: string, name: string, value: string, pending = false) {
  await secret(projectId, 'kept', name, value);
  await m.sql`INSERT INTO project_variable_events (project_id, act, key, detail)
    VALUES (${projectId}, 'created', ${`secret://kept/${name}`},
            ${m.sql.json({ secret: true, kept: { name, expiresAt: pending ? '2026-12-01T00:00:00Z' : null } })})`;
}

/** What the database said when the deploy was refused: the driver wraps it, the cause carries it. */
const refusal = async (): Promise<string> => {
  try {
    await m.migrate();
  } catch (err) {
    const cause = (err as { cause?: { message?: string } }).cause;
    return cause?.message ?? String(err);
  }
  return 'the migration was not refused';
};

const held = (projectId: string) =>
  m.sql<{ scope: string; name: string; v: string }[]>`
    SELECT scope, name, convert_from(value_enc, 'UTF8') AS v FROM project_secrets
     WHERE project_id = ${projectId} ORDER BY scope, name`;

describe('0780: a kept secret is an ordinary project secret an agent can use', () => {
  it('moves the kept rows of two projects to scope room, names and values kept, none deleted', async () => {
    const a = await project({
      actingSecrets: [{ secret: 'secret://dev/qa', readers: ['master'] }],
    });
    const b = await project({});
    await secret(a, 'dev', 'qa', 'qa-value');
    await kept(a, 'user-id-user-credential-ddc186', 'value-a1');
    await kept(a, 'adminhub-token', 'value-a2', true);
    await kept(b, 'epod-key', 'value-b1', true);
    const before = await m.sql`SELECT count(*)::int AS n FROM project_secrets`;
    const notices: string[] = [];
    await m.migrate((n) => notices.push(n));

    expect(await held(a)).toEqual([
      { scope: 'dev', name: 'qa', v: 'qa-value' },
      { scope: 'room', name: 'adminhub-token', v: 'value-a2' },
      { scope: 'room', name: 'user-id-user-credential-ddc186', v: 'value-a1' },
    ]);
    expect(await held(b)).toEqual([{ scope: 'room', name: 'epod-key', v: 'value-b1' }]);
    expect(await m.sql`SELECT count(*)::int AS n FROM project_secrets`).toEqual(before);
    expect(await m.sql`SELECT 1 FROM project_secrets WHERE scope = 'kept'`).toEqual([]);

    // declared for the acting door, the owner's own declaration untouched, revision moved
    const [da] = await m.sql<{ revision: number; document: { actingSecrets: unknown[] } }[]>`
      SELECT revision, document FROM project_config_documents WHERE project_id = ${a}`;
    expect(da?.revision).toBe(4);
    expect(da?.document.actingSecrets).toEqual([
      { secret: 'secret://dev/qa', readers: ['master'] },
      { secret: 'secret://room/adminhub-token', readers: ['master', 'runs'] },
      { secret: 'secret://room/user-id-user-credential-ddc186', readers: ['master', 'runs'] },
    ]);
    const [db_] = await m.sql<{ document: { actingSecrets: unknown[] } }[]>`
      SELECT document FROM project_config_documents WHERE project_id = ${b}`;
    expect(db_?.document.actingSecrets).toEqual([
      { secret: 'secret://room/epod-key', readers: ['master', 'runs'] },
    ]);

    // the audit keeps every earlier row and says the pending one is approved
    const events = await m.sql<{ act: string; key: string }[]>`
      SELECT act, key FROM project_variable_events WHERE project_id = ${b} ORDER BY at, id`;
    expect(events).toEqual([
      { act: 'created', key: 'secret://kept/epod-key' },
      { act: 'approved', key: 'secret://kept/epod-key' },
    ]);

    // the count per project
    expect(notices.filter((n) => n.includes(a) && n.includes('moved 2 kept'))).toHaveLength(1);
    expect(notices.filter((n) => n.includes(b) && n.includes('moved 1 kept'))).toHaveLength(1);
  });

  it('aborts naming the project when room/<name> is already held, overwriting and dropping nothing', async () => {
    const a = await project();
    await kept(a, 'epod-key', 'kept-value');
    await secret(a, 'room', 'epod-key', 'room-value');
    await expect(refusal()).resolves.toMatch(/secret:\/\/room\/epod-key already/);
    expect(await held(a)).toEqual([
      { scope: 'kept', name: 'epod-key', v: 'kept-value' },
      { scope: 'room', name: 'epod-key', v: 'room-value' },
    ]);
  });

  it('aborts naming the project that holds kept secrets and no config document', async () => {
    const a = await project(null);
    await kept(a, 'epod-key', 'kept-value');
    await expect(refusal()).resolves.toMatch(/no config document/);
    expect(await held(a)).toEqual([{ scope: 'kept', name: 'epod-key', v: 'kept-value' }]);
  });

  it('aborts where the declarations would pass 50', async () => {
    const declared = Array.from({ length: 50 }, (_, i) => ({
      secret: `secret://dev/s${i}`,
      readers: ['master'],
    }));
    const a = await project({ actingSecrets: declared });
    await kept(a, 'epod-key', 'kept-value');
    await expect(refusal()).resolves.toMatch(/over the 50/);
    expect(await held(a)).toEqual([{ scope: 'kept', name: 'epod-key', v: 'kept-value' }]);
  });

  it('applies to a database with no kept row, changing nothing', async () => {
    const a = await project({});
    await secret(a, 'dev', 'qa', 'qa-value');
    await m.migrate();
    expect(await held(a)).toEqual([{ scope: 'dev', name: 'qa', v: 'qa-value' }]);
    const [d] = await m.sql<{ revision: number }[]>`
      SELECT revision FROM project_config_documents WHERE project_id = ${a}`;
    expect(d?.revision).toBe(3);
  });
});

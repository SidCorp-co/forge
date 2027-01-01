// @direct-test-of packages/core/drizzle/migrations/0990_a_secret_ask_is_a_state_of_its_entry.sql
// ISS-2411 c4: every open secret ask moves onto the entry it asks for, grouped by slot, and the store of
// asks is gone; the counts before and after are said by the migration and checked here.

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  groundBefore,
  type MigrationDb,
  type MigrationGround,
} from '../helpers/migration-ground.js';

const TAG = '0990_a_secret_ask_is_a_state_of_its_entry';

let ground: MigrationGround;
let m: MigrationDb;
let projectId: string;
let connectionId: string;
let roomId: string;

beforeAll(async () => {
  ground = await groundBefore(TAG);
}, 120_000);

afterAll(async () => {
  await ground.drop();
});

beforeEach(async () => {
  m = await ground.fresh();
  const userId = randomUUID();
  const orgId = randomUUID();
  projectId = randomUUID();
  connectionId = randomUUID();
  await m.sql`INSERT INTO users (id, email, password_hash, kind) VALUES (${userId}, ${`${userId}@forge.test`}, '!x', 'human')`;
  await m.sql`INSERT INTO organizations (id, slug, name, is_personal, created_by) VALUES (${orgId}, ${`org-${orgId.slice(0, 8)}`}, 'Org', false, ${userId})`;
  await m.sql`INSERT INTO projects (id, slug, name, org_id, created_by) VALUES (${projectId}, ${`p-${projectId.slice(0, 8)}`}, 'P', ${orgId}, ${userId})`;
  await m.sql`INSERT INTO integration_connections (id, owner_type, owner_id, provider, config) VALUES (${connectionId}, 'user', ${userId}, 'rocketchat', ${m.sql.json({ serverUrl: 'https://chat.example.test' })})`;
  const [binding] = await m.sql<{ id: string }[]>`
    INSERT INTO integration_bindings (project_id, connection_id, provider, role, config, label)
    VALUES (${projectId}, ${connectionId}, 'rocketchat', 'service', ${m.sql.json({ rids: ['GROUP1'] })}, 'support')
    RETURNING id`;
  const [room] = await m.sql<{ id: string }[]>`
    INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, principal_user_id)
    VALUES (${projectId}, ${String(binding?.id)}, ${connectionId}, 'GROUP1', ${userId}) RETURNING id`;
  roomId = String(room?.id);
});

afterEach(async () => {
  await m.drop();
});

interface Planted {
  thread?: string;
  kind: 'variable' | 'testing' | 'integration';
  slot: Record<string, string | null>;
  slotKey: string;
  age?: string;
  filled?: boolean;
  write?: { expires: string; used?: boolean };
}

async function ask(p: Planted): Promise<string> {
  const id = randomUUID();
  const hash = p.write ? randomUUID().replaceAll('-', '') : null;
  await m.sql`
    INSERT INTO support_secret_asks
      (id, project_id, room_id, thread, kind, slot, slot_key, link, why, created_at,
       write_hash, write_expires_at, write_used_at, write_used_from, filled_at, filled_fingerprint, filled_via)
    VALUES (${id}, ${projectId}, ${roomId}, ${p.thread ?? 't-1'}, ${p.kind}, ${m.sql.json(p.slot)}, ${p.slotKey},
      'https://forge.test/secrets', 'planted', now() - ${p.age ?? '1 hour'}::interval,
      ${hash}, ${p.write ? m.sql`now() + ${p.write.expires}::interval` : null},
      ${p.write?.used ? m.sql`now()` : null}, ${p.write?.used ? '203.0.113.7 curl/8.5.0' : null},
      ${p.filled ? m.sql`now()` : null}, ${p.filled ? 'fp' : null}, ${p.filled ? 'page' : null})`;
  return id;
}

const variableSlot = (key: string, environment: string | null) => ({
  kind: 'variable' as const,
  slot: { key, environment },
  slotKey: `variable:${projectId}:${environment ?? '*'}:${key}`,
});

describe('0990: secret asks move onto their entries', () => {
  it('carries every open ask onto its entry, counts before and after, and drops the store', async () => {
    // many asks for one slot, from two threads, one with a used link and one with an expired link
    const a1 = await ask({ ...variableSlot('API_TOKEN', 'staging'), thread: 't-1' });
    const a2 = await ask({
      ...variableSlot('API_TOKEN', 'staging'),
      thread: 't-2',
      write: { expires: '10 minutes', used: true },
    });
    const a3 = await ask({
      ...variableSlot('API_TOKEN', 'staging'),
      thread: 't-2',
      write: { expires: '-5 minutes' },
    });
    // a named secret and an integration credential
    const t1 = await ask({
      kind: 'testing',
      slot: { profile: 'staging', actor: 'admin', ref: 'secret://testing/admin' },
      slotKey: `secret:${projectId}:secret://testing/admin`,
    });
    const i1 = await ask({
      kind: 'integration',
      slot: { provider: 'rocketchat', connection: connectionId },
      slotKey: `connection:${connectionId}`,
    });
    // told with no entry left, past the week, or for a connection gone: counted, not carried
    await ask({ ...variableSlot('OLD', null), filled: true });
    await ask({ ...variableSlot('STALE', null), age: '9 days' });
    await ask({
      kind: 'integration',
      slot: { provider: 'rocketchat', connection: randomUUID() },
      slotKey: 'connection:gone',
    });

    const notices: string[] = [];
    await m.migrate((n) => notices.push(n));
    expect(notices.find((n) => n.includes('ISS-2411'))).toBe(
      'ISS-2411 secret asks before: 8 (6 waiting and 1 told in the week, 1 past it); after: 5 asks on 2 entries (2 made requested) and 1 connections, 2 whose slot is gone',
    );

    const [store] = await m.sql<
      { t: string | null }[]
    >`SELECT to_regclass('public.support_secret_asks')::text AS t`;
    expect(store?.t).toBeNull();

    const entries = await m.sql<
      {
        key: string;
        environment: string | null;
        secret_scope: string;
        secret_name: string;
        fingerprint: string | null;
        value_name: string | null;
        requested: { slotKey: string; asks: { id: string; thread: string; write: unknown }[] };
      }[]
    >`SELECT key, environment, secret_scope, secret_name, fingerprint, value_name, requested
        FROM project_variables WHERE project_id = ${projectId} ORDER BY key`;
    expect(entries.map((e) => [e.key, e.environment, e.fingerprint, e.value_name])).toEqual([
      ['API_TOKEN', 'staging', null, null],
      ['secret://testing/admin', null, null, null],
    ]);
    const [api, named] = entries;
    expect(api?.requested.asks.map((a) => [a.id, a.thread])).toEqual([
      [a1, 't-1'],
      [a2, 't-2'],
      [a3, 't-2'],
    ]);
    expect(api?.requested.asks[1]?.write).toMatchObject({
      usedFrom: '203.0.113.7 curl/8.5.0',
      usedAt: expect.stringMatching(/Z$/),
    });
    const expired = api?.requested.asks[2]?.write as { expiresAt: string; usedAt: null };
    expect(new Date(expired.expiresAt).getTime()).toBeLessThan(Date.now());
    expect(expired.usedAt).toBeNull();
    expect(named).toMatchObject({ secret_scope: 'testing', secret_name: 'admin' });
    expect(named?.requested.asks.map((a) => a.id)).toEqual([t1]);

    const [connection] = await m.sql<{ requested: { asks: { id: string }[] } }[]>`
      SELECT requested FROM integration_connections WHERE id = ${connectionId}`;
    expect(connection?.requested.asks.map((a) => a.id)).toEqual([i1]);
  });

  it('puts the asks on an entry already held, keeping its value and a told ask’s fill', async () => {
    await m.sql`INSERT INTO project_secrets (project_id, scope, name, value_enc) VALUES (${projectId}, 'var', 'v-held', '\\x00')`;
    await m.sql`
      INSERT INTO project_variables (project_id, key, environment, secret, protected, secret_name, fingerprint)
      VALUES (${projectId}, 'HELD', NULL, true, false, 'v-held', 'fp-held')`;
    const id = await ask({ ...variableSlot('HELD', null), age: '2 hours' });
    const told = await ask({ ...variableSlot('HELD', null), filled: true });
    await m.migrate();
    const rows = await m.sql<
      { fingerprint: string; value_name: string; asks: { id: string; filled: unknown }[] }[]
    >`SELECT fingerprint, value_name, requested->'asks' AS asks FROM project_variables WHERE project_id = ${projectId}`;
    expect(rows).toMatchObject([{ fingerprint: 'fp-held', value_name: 'v-held' }]);
    expect(rows[0]?.asks.map((a) => [a.id, a.filled])).toEqual([
      [id, null],
      [told, { at: expect.stringMatching(/Z$/), fingerprint: 'fp', via: 'page', by: null }],
    ]);
  });

  it('refuses an entry holding neither a value nor a request, and a value with no stored secret', async () => {
    await m.migrate();
    await expect(
      m.sql`INSERT INTO project_variables (project_id, key, environment, secret, protected, secret_name)
            VALUES (${projectId}, 'NOTHING', NULL, true, false, 'v-nothing')`,
    ).rejects.toThrow(/project_variables_requested_chk/);
    await expect(
      m.sql`INSERT INTO project_variables (project_id, key, environment, secret, protected, secret_name, fingerprint)
            VALUES (${projectId}, 'NO_VALUE', NULL, true, false, 'v-none', 'fp')`,
    ).rejects.toThrow(/project_variables_value_fk/);
  });

  it('aborts naming the ask whose testing credential is no secret ref', async () => {
    const id = await ask({
      kind: 'testing',
      slot: { profile: 'staging', actor: 'admin', ref: 'var://NOT_A_SECRET' },
      slotKey: 'secret:x',
    });
    const err = await m.migrate().then(
      () => null,
      (e: unknown) => e as Error & { cause?: Error },
    );
    expect(err?.cause?.message ?? err?.message).toMatch(new RegExp(`secret ask ${id} names`));
  });
});

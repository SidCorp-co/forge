import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/owner-connection-act.ts
// @direct-test-of packages/core/src/support/owner-forge-act.ts
// @direct-test-of packages/core/src/integrations/connection-config-patch.ts
// ISS-1456 (ISS-2397 c1): connection.set sets a Sentry connection's label and targets as the owner,
// through the connection's own check; a secret anywhere in it is refused by name and kept nowhere.

const w = new AgentWorld();
let chat: StandInRocketChat;
let slug = '';
let chuong = '';
const connection = randomUUID();
const TOKEN = 'sntrys_live_token_typed_in_the_room';
const INSIDE = `sntrys_${'Ab1Cd2Ef3Gh4'.repeat(4)}`;
const AS_LABEL = `sntryu_${'Zq9Xw8Vu7Ts6'.repeat(4)}`;

async function askBy(who: typeof chat.alice, text: string, args: Record<string, unknown>) {
  let out: Record<string, unknown> = {};
  await w.hear(
    () => chat.say(who, text),
    async (_t, act, message) => {
      out = await act({
        action: 'owner_forge_act',
        thread: String(message().thread),
        message: String(message().message),
        project: slug,
        act: 'connection.set',
        item: 'Sentry',
        ...args,
      });
    },
  );
  return out;
}

const stored = async () => {
  const [row] = await rows<{ display_name: string; config: { targets?: unknown[] } }>(
    sql`SELECT display_name, config FROM integration_connections WHERE id = ${connection}`,
  );
  return row;
};

async function storesHolding(value: string): Promise<string[]> {
  const columns = await rows<{ t: string; c: string }>(sql`
    SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c
      JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
       AND c.data_type IN ('text', 'character varying', 'jsonb', 'json', 'ARRAY')`);
  const held: string[] = [];
  for (const { t, c } of columns) {
    const [row] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM ${sql.identifier(t)} WHERE ${sql.identifier(c)}::text LIKE ${`%${value}%`}`,
    );
    if (row?.n) held.push(`${t}.${c}`);
  }
  return held;
}

const TARGETS = [{ label: 'web', organizationSlug: 'sidcorp', projectSlug: 'epod-web' }];

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
  const [project] = await rows<{ slug: string; org_id: string }>(
    sql`SELECT slug, org_id FROM projects WHERE id = ${w.projectId}`,
  );
  slug = String(project?.slug);
  chuong = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, chuong, 'admin');
  await db.execute(sql`
    INSERT INTO organization_members (org_id, user_id, role) VALUES (${project?.org_id}, ${chuong}, 'admin')
    ON CONFLICT (org_id, user_id) DO UPDATE SET role = 'admin'`);
  await db.execute(sql`
    INSERT INTO integration_connections (id, owner_type, owner_id, provider, active, display_name, config)
    VALUES (${connection}, 'org', ${project?.org_id}, 'sentry', true, 'Sentry', ${JSON.stringify({ host: 'sentry.io' })}::jsonb)`);
  const namespace = new URL(chat.serverUrl).host;
  await db.execute(sql`
    INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
    VALUES ('rocketchat', ${namespace}, ${chat.alice.userId}, ${chat.alice.username}, ${chuong}, 'channel_email_match')`);
}, 120_000);

afterAll(async () => {
  await w.stop();
});

describe("ISS-1456: a Sentry connection's targets set from the owner's room", () => {
  it('refuses a secret by name, keeps no word of it on the record, and changes nothing', async () => {
    const out = await askBy(chat.alice, 'token sentry đây', { connection: { authToken: TOKEN } });
    expect(code(out), JSON.stringify(out)).toBe('SUPPORT_CONNECTION_SECRET');
    expect(JSON.stringify(out)).toContain('authToken');
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    const kept = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE input::text LIKE ${`%${TOKEN}%`}`,
    );
    expect(kept[0]?.n).toBe(0);
    expect(await storesHolding(TOKEN)).toEqual([]);
    expect((await stored())?.config.targets).toBeUndefined();
  });

  it.each([
    [
      'a secret field of a target',
      { label: 'web', organizationSlug: 'sidcorp', projectSlug: 'epod-web', authToken: INSIDE },
      INSIDE,
      '/connection/targets/0/authToken',
    ],
    [
      "a token-shaped value in a target's own field",
      { label: AS_LABEL, organizationSlug: 'sidcorp', projectSlug: 'epod-web' },
      AS_LABEL,
      '/connection/targets/0/label',
    ],
  ])(
    'refuses %s by name, keeps it in no store, and sets nothing',
    async (_what, target, secret, path) => {
      const out = await askBy(chat.alice, 'thêm project sentry web', {
        connection: { targets: [target] },
      });
      expect(code(out), JSON.stringify(out)).toBe('SUPPORT_CONNECTION_SECRET');
      expect(JSON.stringify(out)).toContain(path);
      expect(JSON.stringify(out)).not.toContain(secret);
      expect(await storesHolding(secret)).toEqual([]);
      expect(await storesHolding(secret.slice(-16))).toEqual([]);
      expect((await stored())?.config.targets).toBeUndefined();
    },
  );

  it("refuses a target the connection's own check refuses, and writes nothing", async () => {
    const out = await askBy(chat.alice, 'thêm project sentry', {
      connection: { targets: [{ organizationSlug: 'sidcorp' }] },
    });
    expect(code(out), JSON.stringify(out)).toBe('CONFIG_REFUSED');
    expect(JSON.stringify(out)).toContain('label');
    expect((await stored())?.config.targets).toBeUndefined();
  });

  it('sets the targets and label as he said them, as him', async () => {
    const out = await askBy(chat.alice, 'lỗi web lấy từ sentry project epod-web', {
      connection: { targets: TARGETS, label: 'Sentry EPOD' },
    });
    expect(out.ok, JSON.stringify(out)).not.toBe(false);
    expect(JSON.stringify(out)).toContain('targets web');
    const row = await stored();
    expect(row?.display_name).toBe('Sentry EPOD');
    expect(row?.config).toEqual({ host: 'sentry.io', targets: TARGETS });
  });
});

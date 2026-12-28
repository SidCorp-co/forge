// @direct-test-of packages/core/src/masters/owed-compose.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/master-voice-asked-open.ts
// @direct-test-of packages/core/src/support/master-promise.ts
// @direct-test-of packages/core/src/support/owner-wait-day.ts
// @direct-test-of packages/core/src/db/schema-support.ts
// @direct-test-of packages/core/src/masters/owed-written.ts
// ISS-2304 r9: `support_actions` holds every room line of every project; over 300k lines each owed room read
// that scanned it whole took 60 to 223 ms. A scan with no index condition here is one that reads it whole.

import { appendFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { currentLegName, currentQueryTiming } from '../../src/db/query-timing.js';
import { owedWrittenBetween } from '../../src/masters/owed-written.js';
import { api } from '../helpers/api.js';
import { createTestProject, createTestUser, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

type Plan = {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Index Cond'?: string;
  'Recheck Cond'?: string;
  Plans?: Plan[];
};
type Client = { unsafe: (...args: unknown[]) => Promise<unknown[]> };

const ROOM_PARTS = new Set(['owed-room-asks', 'owed-owner-waits']);
const LINES = 60_000;

const w = new SupportWorld();

beforeAll(async () => {
  await w.start();
  const chat = w.chat as StandInRocketChat;
  const [home] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [String(home?.slug)] },
  });
  const [room] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
  );
  const other = (await createTestProject(w.ownerId, { name: 'Another desk' })).id;
  const principal = (await createTestUser({ verified: true })).id;
  const [otherRoom] = await rows<{ id: string }>(
    sql`INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, kind, scope, principal_user_id)
        SELECT ${other}::uuid, binding_id, connection_id, 'another-rid', kind, scope, ${principal}::uuid
          FROM support_rooms WHERE id = ${room?.id}::uuid
        RETURNING id`,
  );
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, tool, input, external_id, delivered_at, created_at)
    SELECT CASE WHEN g % 10 = 0 THEN ${room?.id}::uuid ELSE ${otherRoom?.id}::uuid END,
           CASE WHEN g % 10 = 0 THEN ${w.projectId}::uuid ELSE ${other}::uuid END,
           't' || (g % 2000),
           (ARRAY['message_in', 'reply', 'routed', 'announced', 'reply'])[1 + g % 5],
           CASE WHEN g % 5 = 0 THEN 'member' ELSE 'session' END,
           CASE WHEN g % 5 = 0 THEN 'u-' || (g % 40) END,
           CASE WHEN g % 5 = 4 THEN (ARRAY['master_post', 'owner_wait_surface', 'asked_waiting', 'master_promise', 'master_settle', 'reply'])[1 + g % 6] END,
           jsonb_build_object('text', repeat('a line of the room ', 12), 'of', gen_random_uuid()::text),
           'line-' || g,
           CASE WHEN g % 5 = 0 THEN now() END,
           now() - interval '4 days' - (g % 40000) * interval '1 minute'
      FROM generate_series(1, ${LINES}) g`);
  await db.execute(sql`ANALYZE support_actions`);
}, 240_000);

afterAll(() => w.stop());

function wholeTable(plan: Plan): string[] {
  const reads =
    (plan['Node Type'] === 'Seq Scan' && plan['Relation Name'] === 'support_actions') ||
    (/Index/.test(plan['Node Type']) &&
      (plan['Index Name'] ?? '').startsWith('support_actions') &&
      !plan['Index Cond']);
  const here = reads ? [`${plan['Node Type']} ${plan['Index Name'] ?? plan['Relation Name']}`] : [];
  return [...here, ...(plan.Plans ?? []).flatMap(wholeTable)];
}

describe("a master's owed read over the room lines of every project", () => {
  it('finds the room rows it owes through an index on what it filters, never by reading every line', async () => {
    const client = (db as unknown as { $client: Client }).$client;
    const unsafe = client.unsafe;
    const sent: { text: string; args: unknown[]; part: string }[] = [];
    client.unsafe = (...args: unknown[]) => {
      const part = currentLegName() ?? '';
      if (currentQueryTiming() && ROOM_PARTS.has(part) && /support_actions/.test(String(args[0])))
        sent.push({ text: String(args[0]), args: (args[1] as unknown[]) ?? [], part });
      return unsafe(...args);
    };
    try {
      const res = await api(w.owner, 'GET', `/api/projects/${w.projectId}/masters/owed`);
      expect(res.status, JSON.stringify(res.body).slice(0, 400)).toBe(200);
    } finally {
      client.unsafe = unsafe;
    }
    expect(sent.length, 'the room parts sent no read of the room lines').toBeGreaterThan(0);
    const whole: string[] = [];
    for (const s of sent) {
      const [row] = (await client.unsafe(`EXPLAIN (FORMAT JSON) ${s.text}`, s.args)) as {
        'QUERY PLAN': { Plan: Plan }[];
      }[];
      const found = wholeTable(row?.['QUERY PLAN'][0]?.Plan as Plan);
      if (found.length > 0)
        whole.push(
          `${s.part}: ${found.join(', ')} in ${s.text.replace(/\s+/g, ' ').slice(0, 160)}`,
        );
    }
    expect(whole, 'a read of the room lines read every line of every room').toEqual([]);
  });

  it("checks the project's room writes since a kept composition through an index on project and age (r13, 0892)", async () => {
    const client = (db as unknown as { $client: Client }).$client;
    const unsafe = client.unsafe;
    const sent: { text: string; args: unknown[] }[] = [];
    client.unsafe = (...args: unknown[]) => {
      if (/FROM support_actions/.test(String(args[0])))
        sent.push({ text: String(args[0]), args: (args[1] as unknown[]) ?? [] });
      return unsafe(...args);
    };
    try {
      await owedWrittenBetween(w.projectId, new Date(Date.now() - 60_000), new Date());
    } finally {
      client.unsafe = unsafe;
    }
    expect(sent).toHaveLength(1);
    const [row] = (await client.unsafe(
      `EXPLAIN (FORMAT JSON) ${sent[0]?.text}`,
      sent[0]?.args,
    )) as {
      'QUERY PLAN': { Plan: Plan }[];
    }[];
    const plan = row?.['QUERY PLAN'][0]?.Plan as Plan;
    const nodes = (p: Plan): Plan[] => [p, ...(p.Plans ?? []).flatMap(nodes)];
    const used = nodes(plan).find((p) => p['Index Name'] === 'support_actions_project_created_idx');
    if (process.env.OWED_SCALE_OUT)
      appendFileSync(process.env.OWED_SCALE_OUT, `${JSON.stringify(used)}\n`);
    expect(wholeTable(plan)).toEqual([]);
    expect(used?.['Index Cond'], JSON.stringify(plan)).toMatch(/project_id/);
  });
});

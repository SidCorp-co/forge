// ISS-2304 r22: the owed read right after a room write reads the room parts again in the request; on forge-dev each
// took 4 s, reading by room history. Here: a voiced room with a month of lines beside other projects' rooms.
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/request-slips.ts
// @direct-test-of packages/core/src/support/placed-owner.ts
// @direct-test-of packages/core/src/support/master-voice-person.ts
// @direct-test-of packages/core/src/support/master-context-linked.ts
// @direct-test-of packages/core/src/support/master-voice-asked.ts
// @direct-test-of packages/core/src/support/master-voice-status.ts
// @direct-test-of packages/core/src/support/owed-reach.ts
// @direct-test-of packages/core/src/masters/owed-compose.ts
import { appendFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  currentLegName,
  newQueryTiming,
  withQueryLeg,
  withQueryTiming,
} from '../../src/db/query-timing.js';
import { withReadMemo } from '../../src/db/read-memo.js';
import { heardWithContext } from '../../src/execution-ports-heard.js';
import { resetOwedCache } from '../../src/masters/owed-cache.js';
import { projectRequestSlips } from '../../src/support/request-slips.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

vi.unmock('../../src/masters/owed-cache.js');

type Client = { unsafe: (...args: unknown[]) => Promise<unknown[]> };

let token: string;
let app: Awaited<typeof import('../../src/index.js')>['app'];
let projectId: string;
let ownerId: string;
let roomId: string;
const OTHER_ROOMS = 19;
/** What the room parts may read for one project over this seed; before r22 they read every project's placements and the room's history. */
const ROWS_READ = 40_000;
const out = (line: string) => {
  if (process.env.OWED_SCALE_OUT) appendFileSync(process.env.OWED_SCALE_OUT, `${line}\n`);
};

async function roomOf(project: string, rid: string): Promise<string> {
  const slug = (
    (await db.execute(sql`SELECT slug FROM projects WHERE id = ${project}::uuid`)) as unknown as {
      slug: string;
    }[]
  )[0]?.slug;
  const principal = (await createTestUser({ kind: 'agent' })).id;
  const [room] = (await db.execute(sql`
    WITH c AS (
      INSERT INTO integration_connections (owner_type, owner_id, provider, active)
      VALUES ('user', ${ownerId}, 'rocketchat', true) RETURNING id
    ), b AS (
      INSERT INTO integration_bindings (connection_id, project_id, provider, role, active, config)
      SELECT c.id, ${project}::uuid, 'rocketchat', 'service', true,
             jsonb_build_object('provider', 'rocketchat', 'rids', jsonb_build_array(${rid}::text),
                                'support', jsonb_build_object('readers', 'users'),
                                'masterVoice', jsonb_build_object('projects', jsonb_build_array(${slug}::text)))
        FROM c RETURNING id, connection_id
    )
    INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, principal_user_id)
    SELECT ${project}::uuid, b.id, b.connection_id, ${rid}, ${principal} FROM b
    RETURNING id`)) as unknown as { id: string }[];
  return String(room?.id);
}

/** A month of a busy voiced room: members asking, core notes, check notices, master posts, replies, settles, operations. */
async function seedHistory(room: string, project: string, prefix: string): Promise<void> {
  const at = (everyMin: number) => sql.raw(`now() - g * interval '${everyMin} minutes'`);
  const n = (everyMin: number) => Math.floor((30 * 24 * 60) / everyMin);
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
    SELECT ${room}::uuid, ${project}::uuid, ${prefix} || 'th-' || (g / 4), 'message_in', 'member', 'u-' || (g % 30), 'Person ' || (g % 30),
           jsonb_build_object('text', 'Where is order ' || g || '? ' || repeat('more words ', 20)),
           jsonb_build_object('voiced', jsonb_build_object('projects', jsonb_build_array(${project}::text))),
           ${prefix} || 'm-' || g, now(), ${at(20)}
      FROM generate_series(1, ${n(20)}::int) g`);
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, output, created_at)
    SELECT ${room}::uuid, ${project}::uuid, ${prefix} || 'th-' || (g * 3), 'message_in', 'core',
           jsonb_build_object('note', 'Issue ' || g || ' reached production. ' || repeat('detail ', 30))
             || CASE WHEN g % 4 = 0 THEN jsonb_build_object('case', gen_random_uuid()::text) ELSE '{}'::jsonb END,
           jsonb_build_object('voiced', jsonb_build_object('projects', jsonb_build_array(${project}::text))),
           ${at(180)}
      FROM generate_series(1, ${n(180)}::int) g`);
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, output, created_at)
    SELECT ${room}::uuid, ${project}::uuid, 'check:' || ${prefix} || 'c:' || g, 'check_result', 'core',
           jsonb_build_object('report', repeat('a check report line ', 60)), '{}'::jsonb, ${at(15)}
      FROM generate_series(1, ${n(15)}::int) g`);
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, external_id, created_at)
    SELECT ${room}::uuid, ${project}::uuid, ${prefix} || 'th-' || (g * 3 / 2), 'routed', 'session', 'master_post',
           jsonb_build_object('text', repeat('an answer ', 40), 'answers', jsonb_build_array(gen_random_uuid()::text)),
           ${prefix} || 'p-' || g, ${at(30)}
      FROM generate_series(1, ${n(30)}::int) g`);
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id, created_at)
    SELECT ${room}::uuid, ${project}::uuid, ${prefix} || 'th-' || (g * 3), 'reply', 'session',
           jsonb_build_object('text', repeat('a reply ', 40)), ${prefix} || 'r-' || g, ${at(60)}
      FROM generate_series(1, ${n(60)}::int) g`);
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
    SELECT ${room}::uuid, ${project}::uuid, ${prefix} || 'th-' || (g * 9), 'operation', 'session',
           (ARRAY['react', 'room_backfill', 'receive'])[1 + g % 3], jsonb_build_object('of', g), ${at(10)}
      FROM generate_series(1, ${n(10)}::int) g`);
  await placeMembers(room, project, prefix);
  // the questions and cases a core note may name (`master-voice-owed.ts:ofResolvedCase`, `ofSettledQuestion`)
  await db.execute(sql`
    INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps)
    SELECT gen_random_uuid(), ${project}::uuid, (ARRAY['open', 'answered'])[1 + g % 2], 'human', '[]'::jsonb
      FROM generate_series(1, 800) g`);
  await db.execute(sql`
    INSERT INTO cases (project_id, title, state, opened_by_role, resolved_at, outcome)
    SELECT ${project}::uuid, 'A case ' || g, (ARRAY['open', 'resolved'])[1 + g % 2], 'asker', CASE WHEN g % 2 = 1 THEN now() END, CASE WHEN g % 2 = 1 THEN 'done' END
      FROM generate_series(1, 300) g`);
}

/** The receiver placed every member line on a point of its thread, as it does on forge-dev (ISS-2193). */
async function placeMembers(room: string, project: string, prefix: string): Promise<void> {
  const [conv] = (await db.execute(sql`
    INSERT INTO conversations (adapter, external_id, shape) VALUES ('rocketchat', ${`conv-${prefix}`}, 'direct')
    RETURNING id`)) as unknown as { id: string }[];
  const conversation = String(conv?.id);
  await db.execute(
    sql`UPDATE support_actions SET conversation_id = ${conversation}::uuid WHERE room_id = ${room}::uuid`,
  );
  await db.execute(sql`
    INSERT INTO conversation_messages (conversation_id, seq, role, content, external_id, created_at)
    SELECT ${conversation}::uuid, row_number() OVER (ORDER BY created_at), 'user', 'a line', external_id, created_at
      FROM support_actions WHERE room_id = ${room}::uuid AND kind = 'message_in' AND actor_kind = 'member'`);
  await db.execute(sql`
    INSERT INTO conversation_nodes (conversation_id, project_id, kind, statement, visibility, born_message_id)
    SELECT DISTINCT ON (a.thread) ${conversation}::uuid, ${project}::uuid, 'wait', a.thread, 'group', m.id
      FROM support_actions a JOIN conversation_messages m ON m.conversation_id = ${conversation}::uuid AND m.external_id = a.external_id
     WHERE a.room_id = ${room}::uuid AND a.kind = 'message_in' AND a.actor_kind = 'member'
     ORDER BY a.thread, a.created_at`);
  await db.execute(sql`
    INSERT INTO conversation_placements (conversation_id, message_id, ord, act, node_id, fingerprint)
    SELECT ${conversation}::uuid, m.id, 1, 'attach', n.id, 'fp-' || m.id
      FROM support_actions a
      JOIN conversation_messages m ON m.conversation_id = ${conversation}::uuid AND m.external_id = a.external_id
      JOIN conversation_nodes n ON n.conversation_id = ${conversation}::uuid AND n.statement = a.thread
     WHERE a.room_id = ${room}::uuid AND a.kind = 'message_in' AND a.actor_kind = 'member'`);
}

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  ownerId = (await createTestUser({ verified: true })).id;
  token = await signUserToken(ownerId);
  projectId = (await createTestProject(ownerId)).id;
  const deviceId = await createTestDevice(ownerId);
  await bindTestRunner(projectId, deviceId);
  roomId = await roomOf(projectId, 'history-room');
  await seedHistory(roomId, projectId, 'h');
  for (let i = 0; i < OTHER_ROOMS; i++) {
    const other = (await createTestProject(ownerId)).id;
    const room = await roomOf(other, `other-room-${i}`);
    await seedHistory(room, other, `o${i}`);
  }
  const [{ n } = { n: 0 }] = (await db.execute(
    sql`SELECT count(*)::int AS n FROM support_actions`,
  )) as unknown as { n: number }[];
  out(`seeded ${n} support_actions`);
  await db.execute(sql`ANALYZE`);
}, 900_000);

afterAll(closeWorld);

async function owed() {
  const res = await app.request(`/api/projects/${projectId}/masters/owed`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { work: { owed: number } };
  return { timing: res.headers.get('Server-Timing') ?? '', owed: body.work.owed };
}

const legOf = (timing: string, leg: string) => {
  const m = new RegExp(`${leg};dur=([\\d.]+);desc="(\\d+) quer\\w*(?:, (\\d+) rows?)?`).exec(
    timing,
  );
  return { ms: Number(m?.[1] ?? 0), queries: Number(m?.[2] ?? 0), rows: Number(m?.[3] ?? 0) };
};

async function hear(): Promise<void> {
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id)
    VALUES (${roomId}::uuid, ${projectId}::uuid, 'th-now', 'message_in', 'member', 'u-now', 'Mai',
            jsonb_build_object('text', 'Is the refund done?'),
            jsonb_build_object('voiced', jsonb_build_object('projects', jsonb_build_array(${projectId}::text))),
            ${`now-${Date.now()}`})`);
}

type Plan = {
  'Relation Name'?: string;
  'Actual Rows'?: number;
  'Actual Loops'?: number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Index Recheck'?: number;
  'Rows Removed by Join Filter'?: number;
  Plans?: Plan[];
};

/** The table rows a plan's scans visited, loops counted: what a statement read, whatever it answered. */
function rowsRead(plan: Plan): number {
  const here = plan['Relation Name']
    ? ((plan['Actual Rows'] ?? 0) +
        (plan['Rows Removed by Filter'] ?? 0) +
        (plan['Rows Removed by Index Recheck'] ?? 0)) *
      (plan['Actual Loops'] ?? 1)
    : 0;
  return here + (plan.Plans ?? []).reduce((n, p) => n + rowsRead(p), 0);
}

/** Each statement the room parts send for one read, with the rows its plan visited. */
async function roomPartsRead(): Promise<{ total: number; each: string[] }> {
  const client = (db as unknown as { $client: Client }).$client;
  const unsafe = client.unsafe;
  const sent: { text: string; args: unknown[] }[] = [];
  client.unsafe = (...args: unknown[]) => {
    if (currentLegName()) sent.push({ text: String(args[0]), args: (args[1] as unknown[]) ?? [] });
    return unsafe(...args);
  };
  try {
    await withQueryTiming(newQueryTiming(), () =>
      withReadMemo(() =>
        withQueryLeg('room-parts', async () => {
          await heardWithContext(projectId);
          await projectRequestSlips(projectId);
        }),
      ),
    );
  } finally {
    client.unsafe = unsafe;
  }
  let total = 0;
  const each: string[] = [];
  for (const s of sent) {
    if (!/^\s*(select|with)/i.test(s.text)) continue;
    const [row] = (await client.unsafe(`EXPLAIN (ANALYZE, FORMAT JSON) ${s.text}`, s.args)) as {
      'QUERY PLAN': { Plan: Plan; 'Execution Time': number }[];
    }[];
    const plan = row?.['QUERY PLAN'][0];
    const read = plan ? rowsRead(plan.Plan) : 0;
    total += read;
    each.push(
      `${read} read, ${plan?.['Execution Time']?.toFixed(1)} ms | ${s.text.replace(/\s+/g, ' ').slice(0, 160)}`,
    );
  }
  return { total, each };
}

describe('the room parts of the owed read over a month of room history (ISS-2304 r22)', () => {
  it("read rows by what is owed, never by the room's history or every project's placements", async () => {
    const { total, each } = await roomPartsRead();
    out(`room parts read ${total} rows\n  ${each.join('\n  ')}`);
    expect(total, each.join('\n')).toBeLessThanOrEqual(ROWS_READ);
  }, 600_000);

  it('the owed read right after a room write reads the room parts in its bound and shows the message', async () => {
    resetOwedCache();
    const first = await owed();
    await hear();
    const after = await owed();
    out(`first: ${first.timing}\nafter: ${after.timing}`);
    for (const leg of ['owed-room-asks', 'owed-request-slips'])
      out(`${leg} ${JSON.stringify(legOf(after.timing, leg))}`);
    expect(after.owed, 'the message heard after the keep is owed').toBeGreaterThan(first.owed);
    expect(after.timing).toMatch(/owed-room-asks;/);
  }, 600_000);
});

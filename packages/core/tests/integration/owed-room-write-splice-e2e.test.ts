// After a room write the owed read reads the room parts again over the kept composition, in the request, and the rest behind (ISS-2304 r21).
// @direct-test-of packages/core/src/masters/owed-cache.ts
// @direct-test-of packages/core/src/masters/owed-compose.ts
import { appendFileSync } from 'node:fs';
import { recordAction } from '@forge/contracts/record-events';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { newQueryTiming, withQueryTiming } from '../../src/db/query-timing.js';
import { withReadMemo } from '../../src/db/read-memo.js';
import { resetOwedCache } from '../../src/masters/owed-cache.js';
import { OWNER_WAIT_TOOL } from '../../src/support/owner-wait-surface.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestUser,
} from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';

vi.unmock('../../src/masters/owed-cache.js');

let token: string;
let app: Awaited<typeof import('../../src/index.js')>['app'];
let projectId: string;
let ownerId: string;
let deviceId: string;
let roomId: string;

const KEPT_STATEMENTS = 20;
const SPLICE_STATEMENTS = 80;
const PEOPLE = 3;
const HEARD_THREADS = 4;

async function seedPeopleAndRoom(): Promise<void> {
  for (let i = 0; i < PEOPLE; i++)
    await addProjectMember(projectId, (await createTestUser({ verified: true })).id, 'member');
  const principal = (await createTestUser({ kind: 'agent' })).id;
  const [room] = (await db.execute(sql`
    WITH c AS (
      INSERT INTO integration_connections (owner_type, owner_id, provider, active)
      VALUES ('user', ${ownerId}, 'rocketchat', true) RETURNING id
    ), b AS (
      INSERT INTO integration_bindings (connection_id, project_id, provider, role, active, config)
      SELECT c.id, p.id, 'rocketchat', 'service', true,
             jsonb_build_object('provider', 'rocketchat', 'rids', jsonb_build_array('splice-room'),
                                'support', jsonb_build_object('readers', 'users'),
                                'masterVoice', jsonb_build_object('projects', jsonb_build_array(p.slug)))
        FROM c, projects p WHERE p.id = ${projectId} RETURNING id, connection_id
    )
    INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, principal_user_id)
    SELECT ${projectId}, b.id, b.connection_id, 'splice-room', ${principal} FROM b
    RETURNING id`)) as unknown as { id: string }[];
  roomId = String(room?.id);
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
    VALUES (${roomId}::uuid, ${projectId}::uuid, 'th-wait', 'reply', 'core', ${OWNER_WAIT_TOOL},
            jsonb_build_object('wait', 'question:none', 'for', ${projectId}::text),
            now() - interval '2 days')`);
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, created_at)
    SELECT ${roomId}::uuid, ${projectId}::uuid, 'th-heard-' || g, 'message_in', 'member', 'u-' || g, 'Lan ' || g,
           jsonb_build_object('text', 'Where is order ' || g || '?'),
           jsonb_build_object('voiced', jsonb_build_object('projects', jsonb_build_array(${projectId}::text))),
           'msg-heard-' || g, now() - g * interval '1 minute'
      FROM generate_series(1, ${HEARD_THREADS}::int) g`);
}

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  ownerId = (await createTestUser({ verified: true })).id;
  token = await signUserToken(ownerId);
  projectId = await seedAtScale(ownerId, {
    requirements: 60,
    criteriaPerRequirement: 3,
    issues: 600,
    criteriaPerIssue: 2,
    verdictsPerCriterion: 1,
    releases: 40,
    feedback: 60,
    activityPerIssue: 2,
    open: 200,
    live: true,
    states: true,
  });
  deviceId = await createTestDevice(ownerId);
  await bindTestRunner(projectId, deviceId);
  await seedPeopleAndRoom();
  await db.execute(sql`ANALYZE`);
}, 600_000);

afterAll(closeWorld);

let heard = 0;
/** A member's message in a room the master voices, heard now: a room ask the master owes from this instant. */
async function hearMessage(): Promise<number> {
  heard += 1;
  const [row] = (await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id)
    VALUES (${roomId}::uuid, ${projectId}::uuid, ${`th-new-${heard}`}, 'message_in', 'member', ${`u-new-${heard}`}, ${`Mai ${heard}`},
            jsonb_build_object('text', ${`Is refund ${heard} done?`}::text),
            jsonb_build_object('voiced', jsonb_build_object('projects', jsonb_build_array(${projectId}::text))),
            ${`msg-new-${heard}`})
    RETURNING created_at`)) as unknown as Array<{ created_at: string }>;
  return Date.parse(String(row?.created_at));
}

async function decide(): Promise<void> {
  await db.execute(sql`
    INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload)
    SELECT i.id, 'user', ${ownerId}::uuid, 'agent', ${recordAction('decision')}, '{}'::jsonb
      FROM issues i WHERE i.project_id = ${projectId}::uuid LIMIT 1`);
}

const ISO = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g;
const CLOCKED = new Set(['hours', 'ageMinutes', 'sinceMs', 'lastActivityAt', 'since', 'at']);
function said(value: unknown): string {
  return JSON.stringify(value, (key, v) =>
    CLOCKED.has(key) ? '<clock>' : typeof v === 'string' ? v.replace(ISO, '<clock>') : v,
  );
}

async function owed() {
  const res = await app.request(`/api/projects/${projectId}/masters/owed`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as {
    composedAt: string;
    work: { owed: number; digest: string };
  };
  const timing = res.headers.get('Server-Timing') ?? '';
  const statements = Number(/desc="(\d+) quer/.exec(timing)?.[1] ?? Number.NaN);
  expect(res.status, JSON.stringify(body).slice(0, 400)).toBe(200);
  return { statements, body, timing };
}

describe('a room write over a kept owed composition (ISS-2304 r21)', () => {
  it('reads only the room parts again, and says what a whole composition says', async () => {
    const { composeOwed, owedPartsOf, ROOM_PARTS } = await import(
      '../../src/masters/owed-compose.js'
    );
    const keep = await withReadMemo(() => composeOwed(deviceId, projectId));
    const parts = owedPartsOf(keep);
    expect(parts).toBeDefined();
    if (!parts) return;
    await hearMessage();
    const whole = await withReadMemo(() => composeOwed(deviceId, projectId));
    expect(said(whole), 'the planted message changes what is owed').not.toBe(said(keep));
    const timing = newQueryTiming();
    const spliced = await withQueryTiming(timing, () =>
      withReadMemo(() =>
        composeOwed(deviceId, projectId, undefined, { parts, reread: ROOM_PARTS }),
      ),
    );
    expect(said(spliced)).toBe(said(whole));
    for (const leg of [
      'owed-standings',
      'owed-admissible',
      'owed-release-acts',
      'owed-live-checks',
    ])
      expect(timing.legs.get(leg)?.queries ?? 0, leg).toBe(0);
    // planted: a splice that leaves the room asks kept hides the message
    const short = new Set([...ROOM_PARTS].filter((k) => k !== 'roomAsks'));
    const hiding = await withReadMemo(() =>
      composeOwed(deviceId, projectId, undefined, { parts, reread: short }),
    );
    expect(said(hiding)).not.toBe(said(whole));
  }, 300_000);

  it('the owed read right after a room write and a decision shows the message without composing the whole', async () => {
    const { composeOwed, workOf } = await import('../../src/masters/owed-compose.js');
    resetOwedCache();
    const first = await owed();
    expect(first.statements).toBeGreaterThan(SPLICE_STATEMENTS * 2);
    await decide();
    await hearMessage();
    const after = await owed();
    if (process.env.OWED_SCALE_OUT)
      appendFileSync(
        process.env.OWED_SCALE_OUT,
        `first ${first.statements} statements; after a room write ${after.statements} | ${after.timing}\n`,
      );
    expect(after.statements, after.timing).toBeLessThanOrEqual(SPLICE_STATEMENTS);
    expect(after.body.composedAt).toBe(first.body.composedAt);
    const whole = await workOf(
      await withReadMemo(() => composeOwed(deviceId, projectId)),
      projectId,
      null,
      false,
    );
    expect(after.body.work.owed).toBe(whole.work.owed);
    expect(after.body.work.digest).toBe(whole.work.digest);
    expect(after.body.work.owed).toBeGreaterThan(first.body.work.owed);
    const next = await owed();
    expect(next.statements, 'a read after the splice takes it as kept').toBeLessThanOrEqual(
      KEPT_STATEMENTS,
    );
    expect(next.body.work.digest).toBe(whole.work.digest);
  }, 300_000);

  // ISS-2304 c2: a restarted core's first owed read took 15.8 s, 12.7 s in the room asks read in the request
  it('a status-due record the composition writes for itself leaves its keep served', async () => {
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, created_at)
      VALUES (${roomId}::uuid, ${projectId}::uuid, 'th-late', 'message_in', 'member', 'u-late', 'Hoa',
              jsonb_build_object('text', 'Is my refund through?'),
              jsonb_build_object('voiced', jsonb_build_object('projects', jsonb_build_array(${projectId}::text))),
              'msg-late', now() - interval '15 minutes')`);
    resetOwedCache();
    const first = await owed();
    const [due] = (await db.execute(sql`
      SELECT count(*)::int AS n FROM support_actions
       WHERE project_id = ${projectId}::uuid AND tool = 'status_due'
         AND created_at > ${first.body.composedAt}::timestamptz`)) as unknown as { n: number }[];
    expect(due?.n, 'the composition recorded the late message after it began').toBeGreaterThan(0);
    const next = await owed();
    expect(next.statements, next.timing).toBeLessThanOrEqual(KEPT_STATEMENTS);
    expect(next.body.composedAt).toBe(first.body.composedAt);
  }, 300_000);
});

// @direct-test-of packages/core/src/masters/owed-compose.ts
// @direct-test-of packages/core/src/masters/owed-read.ts
// @direct-test-of packages/core/src/pipeline/wedge-landed.ts
// @direct-test-of packages/core/src/pipeline/wedge-owed.ts
// @direct-test-of packages/core/src/release-batch/served-carriage.ts
// @direct-test-of packages/core/src/issues/search.ts
// @direct-test-of packages/core/src/issues/standing-read.ts
// @direct-test-of packages/core/src/requirements/owed-breakdowns.ts
// @direct-test-of packages/core/src/requirements/list-rows.ts
// @direct-test-of packages/core/src/release-batch/master-owed-acts.ts
// @direct-test-of packages/core/src/standing/read.ts
// @direct-test-of packages/core/src/standing/master-owed.ts
// @direct-test-of packages/core/src/devices/admissible.ts
// @direct-test-of packages/core/src/steward-notes/store.ts
// @direct-test-of packages/core/src/steward/asks.ts
// @direct-test-of packages/core/src/db/query-timing.ts
// @direct-test-of packages/core/src/issues/criteria/verdict-counting.ts

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { withPageReads } from '../../src/db/observed-reads.js';
import { currentQueryTiming, newQueryTiming, withQueryTiming } from '../../src/db/query-timing.js';
import { withReadMemo } from '../../src/db/read-memo.js';
import { fingerprintOf, shapeTextOf } from '../../src/db/statement-shapes.js';
import { OWNER_WAIT_TOOL } from '../../src/support/owner-wait-surface.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestUser,
} from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';
import { statementDepths } from '../helpers/statement-depth.js';

let token: string;
let projectId: string;
let deviceId: string;
let app: Awaited<typeof import('../../src/index.js')>['app'];

type Unsafe = (
  ...args: unknown[]
) => PromiseLike<unknown> & { handle: () => unknown; executed?: boolean };

async function measured(path: string) {
  const client = (db as unknown as { $client: { unsafe: Unsafe } }).$client;
  const sent: string[] = [];
  const unsafe = client.unsafe;
  client.unsafe = (...args: unknown[]) => {
    if (currentQueryTiming()) sent.push(String(args[0]));
    return unsafe(...args);
  };
  try {
    const started = performance.now();
    const res = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
    const text = await res.text();
    const timing = res.headers.get('Server-Timing') ?? '';
    const counted = Number(/desc="(\d+) quer/.exec(timing)?.[1] ?? sent.length);
    sent.splice(counted);
    const shapes = new Map<string, number>();
    const texts = new Map<string, string>();
    for (const t of sent) {
      shapes.set(fingerprintOf(t), (shapes.get(fingerprintOf(t)) ?? 0) + 1);
      texts.set(fingerprintOf(t), t);
    }
    const repeated = [...shapes].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
    if (process.env.OWED_SCALE_OUT)
      appendFileSync(
        process.env.OWED_SCALE_OUT,
        `${[
          `## ${path} -> ${res.status}: ${(performance.now() - started).toFixed(0)} ms, ${sent.length} statements | ${timing}`,
          ...repeated
            .slice(0, 40)
            .map(
              ([fp, n]) =>
                `  x${n} ${(texts.get(fp) ?? shapeTextOf(fp) ?? '').replace(/\s+/g, ' ').slice(0, 200)}`,
            ),
        ].join('\n')}\n`,
      );
    return {
      status: res.status,
      statements: sent.length,
      timing,
      text,
      sent,
      most: repeated[0] ?? null,
    };
  } finally {
    client.unsafe = unsafe;
  }
}

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  token = await signUserToken(ownerId);
  projectId = await seedAtScale(ownerId, {
    requirements: 88,
    criteriaPerRequirement: 8,
    issues: 1100,
    criteriaPerIssue: 5,
    verdictsPerCriterion: 2,
    releases: 200,
    feedback: 300,
    activityPerIssue: 8,
    open: 400,
    live: true,
    states: true,
  });
  deviceId = await createTestDevice(ownerId);
  await bindTestRunner(projectId, deviceId);
  await seedPeopleAndRoom(ownerId);
  await db.execute(sql`ANALYZE`);
}, 900_000);

const PEOPLE = 6;
const HEARD_THREADS = 8;

async function seedPeopleAndRoom(ownerId: string): Promise<void> {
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
             jsonb_build_object('provider', 'rocketchat', 'rids', jsonb_build_array('scale-room'),
                                'support', jsonb_build_object('readers', 'users'),
                                'masterVoice', jsonb_build_object('projects', jsonb_build_array(p.slug)))
        FROM c, projects p WHERE p.id = ${projectId} RETURNING id, connection_id
    )
    INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, principal_user_id)
    SELECT ${projectId}, b.id, b.connection_id, 'scale-room', ${principal} FROM b
    RETURNING id`)) as unknown as { id: string }[];
  const roomId = String(room?.id);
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
  await db.execute(sql`
    WITH fb AS (
      INSERT INTO feedback (project_id, fb_seq, kind, title, body, where_seen, reported_by, reporter_agency)
      SELECT ${projectId}::uuid, 9000 + g, 'bug', 'Order ' || g || ' is late', 'heard in th-heard-' || g,
             'The order desk', ${ownerId}::uuid, 'human'
        FROM generate_series(1, ${HEARD_THREADS}::int) g
      RETURNING id, body
    )
    INSERT INTO support_feedback_links (feedback_id, room_id, project_id, thread, last_phase)
    SELECT fb.id, ${roomId}::uuid, ${projectId}::uuid, substring(fb.body FROM 'th-heard-[0-9]+'), 'new'
      FROM fb`);
}

afterAll(closeWorld);

// before the owner waits and heard threads were set reads: 341 cold, 334 warm, 32 steps (ISS-2304 r15);
// before the release roster was shared and the rooms and siblings read once: 268 cold, 256 warm (r16)
const OWED_COLD_STATEMENTS = 258;
const OWED_STATEMENTS = 258;
const LIST_STATEMENTS = 54;
const OWED_STEPS = 28;
// owed and standings rows warm before builders' verdicts alone 17,257 and 13,212 (r17), before the standing's own facts 16,033 and 11,612 (r18)
const OWED_ROWS = 14200;
const STANDINGS_STATEMENTS = 74;
const STANDINGS_ROWS = 10100;

const rowsOf = (timing: string) =>
  Number(/db;dur=[\d.]+;desc="\d+ quer\w+, (\d+) rows/.exec(timing)?.[1] ?? NaN);
const OWED_STANDINGS_STEPS = 8;

const LIST =
  'limit=25&offset=0&sort=standing&withAgentSessions=1&withFailureInfo=1&withPipelineHealth=1&withDependencies=1&withBuckets=1&status=needs_info&status=on_hold&status=awaiting_release';

/** The most times one statement shape may be sent in a read: a shape sent once per row goes over it. */
const SHAPE_REPEATS_MAX = 4;

const PIN = new URL('../fixtures/owed-composed-at-scale.json', import.meta.url);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g;
const CLOCKED = new Set(['hours', 'ageMinutes', 'sinceMs', 'lastActivityAt', 'since', 'at', 'day']);

// lists are pinned as sets: rows the seed writes at one instant tie on every order a part sorts by
function pinned(value: unknown, keys: ReadonlyMap<string, string>, field = ''): unknown {
  if (typeof value === 'string') {
    if (UUID.test(value)) return keys.get(value) ?? '<id>';
    return CLOCKED.has(field) ? '<clock>' : value.replace(ISO, '<clock>');
  }
  if (typeof value === 'number') return CLOCKED.has(field) ? '<clock>' : value;
  if (Array.isArray(value))
    return value
      .map((v) => pinned(v, keys, field))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, pinned(v, keys, k)]),
    );
  return value;
}

describe('the owed work composed cold at forge-dev size', () => {
  it('composes what the seeded project owes as pinned, whatever reads it is composed by, in a bounded number of statements (ISS-2304 c2)', async () => {
    const { composeOwed } = await import('../../src/masters/owed-compose.js');
    const timing = newQueryTiming();
    const started = performance.now();
    const { value: composed } = await withPageReads(() =>
      withQueryTiming(timing, () => withReadMemo(() => composeOwed(deviceId, projectId))),
    );
    const ms = performance.now() - started;
    if (process.env.OWED_SCALE_OUT)
      appendFileSync(
        process.env.OWED_SCALE_OUT,
        `## cold composition: ${ms.toFixed(0)} ms, ${timing.queries} statements\n`,
      );
    const rows = (await db.execute(
      sql`SELECT id, 'ISS-' || iss_seq AS key FROM issues WHERE project_id = ${projectId}`,
    )) as unknown as { id: string; key: string }[];
    const keys = new Map(rows.map((r) => [r.id, r.key]));
    const said = pinned(composed, keys);
    if (process.env.OWED_PIN_WRITE) writeFileSync(PIN, `${JSON.stringify(said, null, 2)}\n`);
    expect(said).toEqual(JSON.parse(readFileSync(PIN, 'utf8')));
    expect(
      timing.queries,
      `one cold composition sent ${timing.queries} statements`,
    ).toBeLessThanOrEqual(OWED_COLD_STATEMENTS);
  }, 600_000);
});

describe('the board list and the owed read at forge-dev size', () => {
  it('reads what a master owes in a bounded number of statements, none sent once per row', async () => {
    const path = `/api/projects/${projectId}/masters/owed`;
    await measured(path);
    const m = await measured(path);
    expect(m.status, m.text.slice(0, 600)).toBe(200);
    expect(
      m.most?.[1] ?? 0,
      `a shape sent ${m.most?.[1]} times: ${m.most?.[0]}`,
    ).toBeLessThanOrEqual(SHAPE_REPEATS_MAX);
    expect(m.statements).toBeLessThanOrEqual(OWED_STATEMENTS);
    expect(rowsOf(m.timing), m.timing).toBeLessThanOrEqual(OWED_ROWS);
    const body = JSON.parse(m.text) as { work: Record<string, unknown> };
    expect(body.work).not.toHaveProperty('nudge');
    expect(body.work.owedLine).toEqual(expect.any(String));
  }, 600_000);

  it('reads the open standings in a bounded number of statements and rows (ISS-2304 r17)', async () => {
    const path = `/api/projects/${projectId}/standings`;
    await measured(path);
    const m = await measured(path);
    expect(m.status, m.text.slice(0, 600)).toBe(200);
    expect(m.statements, m.timing).toBeLessThanOrEqual(STANDINGS_STATEMENTS);
    expect(rowsOf(m.timing), m.timing).toBeLessThanOrEqual(STANDINGS_ROWS);
  }, 600_000);

  it("answers how verdicts count with the builders' verdicts alone, a page of judged ones loading none (ISS-2304 r17)", async () => {
    const { countingOf } = await import('../../src/issues/criteria/verdict-counting.js');
    const verdicts = (await db.execute(sql`
      SELECT v.id, v.verdict FROM criterion_verdicts v JOIN issues i ON i.id = v.issue_id
       WHERE i.project_id = ${projectId} AND v.verdict IN ('pass', 'short')`)) as unknown as {
      id: string;
      verdict: string;
    }[];
    expect(verdicts.length).toBeGreaterThan(1000);
    await countingOf(db, projectId, verdicts);
    const [held] = (await db.execute(sql`
      SELECT count(*) FILTER (WHERE vb.by_builder)::int AS builders
        FROM criterion_verdicts v JOIN issues i ON i.id = v.issue_id
        JOIN verdict_builder_facts vb ON vb.verdict_id = v.id
       WHERE i.project_id = ${projectId} AND v.verdict IN ('pass', 'short')`)) as unknown as {
      builders: number;
    }[];
    const client = (db as unknown as { $client: { unsafe: Unsafe } }).$client;
    const unsafe = client.unsafe;
    const sent: string[] = [];
    client.unsafe = (...args: unknown[]) => {
      if (currentQueryTiming()) sent.push(String(args[0]).replace(/\s+/g, ' ').slice(0, 160));
      return unsafe(...args);
    };
    const timing = newQueryTiming();
    try {
      await withQueryTiming(timing, () => countingOf(db, projectId, verdicts));
    } finally {
      client.unsafe = unsafe;
    }
    expect(
      timing.rows,
      `${verdicts.length} verdicts asked, ${held?.builders} by their builder, at most a row from each other statement:\n${sent.join('\n')}`,
    ).toBeLessThanOrEqual((held?.builders ?? 0) + timing.queries - 1);
  }, 600_000);

  it('builds the requirement standings once: the breakdowns part reads them from the standings part', async () => {
    const m = await measured(`/api/projects/${projectId}/masters/owed`);
    expect(m.status, m.text.slice(0, 600)).toBe(200);
    const sent = Number(/owed-breakdowns;dur=[\d.]+;desc="(\d+) quer/.exec(m.timing)?.[1] ?? NaN);
    expect(sent, m.timing).toBe(0);
  }, 600_000);

  it('reads what waits for a release once a read, not once for each part that asks', async () => {
    const m = await measured(`/api/projects/${projectId}/masters/owed`);
    expect(m.status, m.text.slice(0, 600)).toBe(200);
    // a statement weighing each issue's close: the waiting predicate. The release holds' reads join
    // only the few held issues and ask it of those alone
    const asked = m.sent.filter(
      (t) =>
        t.includes('machine_version') && t.includes('merged_at') && !t.includes('release_holds'),
    );
    expect(
      asked.map((t) => fingerprintOf(t)),
      'the waiting predicate was evaluated once for the roster, the notes owed, the landed rows and the carriers each',
    ).toHaveLength(1);
  }, 600_000);

  it('reads the release facts over one roster, the release acts and the live checks sharing it (ISS-2304 r16)', async () => {
    const m = await measured(`/api/projects/${projectId}/masters/owed`);
    expect(m.status, m.text.slice(0, 600)).toBe(200);
    const facts = m.sent.filter(
      (t) =>
        t.includes('"merged_paths" from "issues"') ||
        t.includes('"requirement_criterion_id" from "issue_criteria"') ||
        t.includes(
          'select "repo_pull_requests"."project_id", "repo_pull_request_issues"."issue_id"',
        ),
    );
    expect(
      facts.length,
      `the roster facts were read once for each part that weighs releases:\n${facts.map((t) => t.replace(/\s+/g, ' ').slice(0, 400)).join('\n')}\n${m.timing}`,
    ).toBe(3);
  }, 600_000);

  it('reads the rooms and the sibling projects of the project once a read, whichever parts ask (ISS-2304 r16)', async () => {
    const m = await measured(`/api/projects/${projectId}/masters/owed`);
    expect(m.status, m.text.slice(0, 600)).toBe(200);
    const rooms = m.sent.filter((t) =>
      /from "support_rooms" where "support_rooms"\."project_id" = \$1 order by/.test(t),
    );
    const siblings = m.sent.filter((t) =>
      /from "projects" where "projects"\."org_id" in \(select/.test(t),
    );
    expect(rooms.length, 'the rooms of the project were read once for each part that asks').toBe(1);
    expect(siblings.length, 'the sibling projects were read once for each part that asks').toBe(1);
  }, 600_000);

  it('sends no further statement once its caller drops it, whichever part asks', async () => {
    const client = (db as unknown as { $client: { unsafe: Unsafe } }).$client;
    const unsafe = client.unsafe;
    const gone = new AbortController();
    let sent = 0;
    let refused = 0;
    client.unsafe = (...args: unknown[]) => {
      if (!currentQueryTiming()) return unsafe(...args);
      try {
        const q = unsafe(...args);
        sent += 1;
        if (sent === 20) gone.abort();
        return q;
      } catch (err) {
        refused += 1;
        throw err;
      }
    };
    try {
      const res = await app.request(`/api/projects/${projectId}/masters/owed`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: gone.signal,
      });
      expect(res.status).toBe(499);
      await new Promise((r) => setTimeout(r, 2_000));
    } finally {
      client.unsafe = unsafe;
    }
    expect(refused).toBeGreaterThan(0);
    expect(sent).toBeLessThan(60);
  }, 600_000);

  it('reads what a master owes in a bounded number of steps, the admissions beside the standings and no note in them', async () => {
    const path = `/api/projects/${projectId}/masters/owed`;
    await measured(path);
    const d = await statementDepths(async () => {
      const res = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
      expect(res.status).toBe(200);
      await res.text();
    });
    const standings = d.sent.get('owed-standings') ?? [];
    const said = `request ${d.request} steps, standings ${d.parts.get('owed-standings')}, admissible ${d.parts.get('owed-admissible')}`;
    if (process.env.OWED_SCALE_OUT)
      appendFileSync(process.env.OWED_SCALE_OUT, `## depth: ${said}\n`);
    expect(d.parts.get('owed-standings'), said).toBeLessThanOrEqual(OWED_STANDINGS_STEPS);
    expect(d.request, said).toBeLessThanOrEqual(OWED_STEPS);
    expect(standings.filter((s) => s.text.includes('steward_notes'))).toEqual([]);
    const admissions = (d.sent.get('owed-admissible') ?? []).find((s) =>
      /FROM runners r\s+JOIN projects p/.test(s.text),
    );
    expect(admissions?.step, said).toBeLessThan(Math.max(...standings.map((s) => s.step)));
  }, 600_000);

  it('reads the board list sorted by standing under a status filter in a bounded number of statements', async () => {
    const path = `/api/projects/${projectId}/issues/search?${LIST}`;
    await measured(path);
    const m = await measured(path);
    expect(m.status, m.text.slice(0, 600)).toBe(200);
    expect(
      m.most?.[1] ?? 0,
      `a shape sent ${m.most?.[1]} times: ${m.most?.[0]}`,
    ).toBeLessThanOrEqual(SHAPE_REPEATS_MAX);
    expect(m.statements).toBeLessThanOrEqual(LIST_STATEMENTS);
  }, 600_000);
});

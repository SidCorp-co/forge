import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { OPERATIONS_ACTION_GRANT } from '@forge/contracts/support-operations';
import { db } from '../../src/db/client.js';
import { feedbackRead } from '../../src/support/ops-feedback-read.js';
import {
  issuesRead,
  projectsRead,
  releasesRead,
  requirementsRead,
} from '../../src/support/ops-reads.js';
import { type RoomRow, roomById } from '../../src/support/store.js';
import {
  createTestFeedback,
  createTestIssue,
  createTestRequirement,
  rows,
} from '../helpers/factories.js';
import { SupportWorld } from '../helpers/support-world.js';

/**
 * @direct-test-of packages/core/src/support/ops-reads.ts
 * @direct-test-of packages/core/src/support/ops-feedback-read.ts
 * @direct-test-of packages/core/src/support/ops-waiting.ts
 * @direct-test-of packages/core/src/support/room-read-words.ts
 */

// ISS-1717 c18 (ISS-1493, ISS-1697): every read act a room's agent takes hands its titles, names,
// waits, notes and handoffs through the room wording. The read acts are derived from the operations
// grant, so a read act added with no poisoned call below turns the first assertion red, and every
// free-text field is planted with internal hands in English and in Vietnamese.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const EN = 'the master, orchestrator, judge, steward, a qa run: ISS-9999 9e174d4534ab';
const VI = 'Nhờ đội kỹ thuật và bên phát triển xem lại'; // i18n-allow: the Vietnamese hands planted
const EN_WORDS = /\b(?:master|orchestrator|judge|steward|qa run)\b/i;
const VI_WORDS = /đội kỹ thuật|bên phát triển/i; // i18n-allow: the Vietnamese hands planted
const HANDLES = /ISS-9999|9e174d4534ab/;

const w = new SupportWorld();
let room: RoomRow;
let slug = '';

/** Every field but a note's or an attachment's `text`: an internal record, marked and stripped of handles, not a title. */
const withoutRecords = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(withoutRecords)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>)
            .filter(([k]) => k !== 'text')
            .map(([k, x]) => [k, withoutRecords(x)]),
        )
      : v;

async function plant(poison: string): Promise<void> {
  await db.execute(sql`UPDATE issues SET title = ${poison} WHERE project_id = ${w.projectId}`);
  await db.execute(sql`UPDATE requirements SET title = ${poison} WHERE project_id = ${w.projectId}`);
  await db.execute(sql`UPDATE feedback SET title = ${poison} WHERE project_id = ${w.projectId}`);
  await db.execute(sql`UPDATE projects SET name = ${poison} WHERE id = ${w.projectId}::uuid`);
  await db.execute(
    sql`UPDATE comments SET body = ${poison} WHERE issue_id IN (SELECT id FROM issues WHERE project_id = ${w.projectId})`,
  );
  await db.execute(
    sql`UPDATE issue_step_contexts SET step = ${poison}, payload = ${JSON.stringify({ summary: poison })}::jsonb WHERE project_id = ${w.projectId}`,
  );
}

async function readEach(): Promise<Record<string, unknown>> {
  const calls: Record<string, () => Promise<unknown>> = {
    projects: () => projectsRead(room),
    issues: () => issuesRead(room, { project: slug, key: 'ISS-7' }),
    releases: () => releasesRead(room, slug),
    requirements: () => requirementsRead(room, slug),
    feedback: () => feedbackRead(room, { project: slug }),
  };
  const reads = Object.entries(OPERATIONS_ACTION_GRANT)
    .filter(([, grant]) => grant === 'read')
    .map(([action]) => action)
    .sort();
  expect(Object.keys(calls).sort(), 'a read act with no poisoned call here').toEqual(reads);
  const out: Record<string, unknown> = {
    list: await issuesRead(room, { project: slug }),
    parked: await issuesRead(room, { project: slug, key: 'ISS-8' }),
  };
  for (const [action, call] of Object.entries(calls)) out[action] = await call();
  return out;
}

beforeAll(async () => {
  await w.start();
  await w.bindTarget({
    rids: [w.chat.rid],
    support: { product: 'Order desk', readers: 'team', grants: { abilities: [] } },
  });
  room = (await roomById(String((await w.rooms())[0]?.id))) as RoomRow;
  const [p] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  slug = String(p?.slug);
  const seven = await createTestIssue(w.projectId, w.ownerId, 7, {
    status: 'in_progress',
    createdAt: new Date(),
  });
  await createTestIssue(w.projectId, w.ownerId, 8, {
    status: 'needs_info',
    createdAt: new Date(),
    waitingKind: 'needs_answer',
  });
  await db.execute(sql`
    INSERT INTO comments (issue_id, author_id, body) VALUES (${seven.id}, ${w.ownerId}, 'a note')`);
  const runId = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, issue_id, kind, status, started_at)
    VALUES (${runId}, ${w.projectId}, ${seven.id}, 'issue', 'running', now())`);
  await db.execute(sql`
    INSERT INTO issue_step_contexts (project_id, issue_id, pipeline_run_id, kind, step, payload)
    VALUES (${w.projectId}, ${seven.id}, ${runId}, 'handoff', 'build', '{"summary":"built"}'::jsonb)`);
  await createTestRequirement(w.projectId, 10, 'Orders sync nightly');
  await createTestFeedback(w.projectId, w.ownerId, 3);
}, 120_000);

afterAll(() => w.stop());

describe("every room read act words its titles, waits, notes and handoffs for the room (ISS-1717 c18)", () => {
  for (const [lang, poison, words] of [
    ['English', EN, EN_WORDS],
    ['Vietnamese', VI, VI_WORDS],
  ] as const) {
    it(`hands no internal hand planted in ${lang} through any free-text field of any read act`, async () => {
      await plant(poison);
      const out = await readEach();
      for (const [read, body] of Object.entries(out)) {
        expect(JSON.stringify(body), `${read} refused`).not.toMatch(/"ok":false/);
        expect(JSON.stringify(body), `${read} hands a handle`).not.toMatch(HANDLES);
        expect(JSON.stringify(withoutRecords(body)), `${read} hands an internal hand`).not.toMatch(
          words,
        );
      }
      const one = JSON.stringify(out.issues);
      expect(one, 'the poisoned title reads as its kind').toContain('"title":"an issue"');
      expect(one, 'the handoff is in the read').toContain('"handoffs":[{');
      expect(JSON.stringify(out.parked), 'the parked issue carries its wait').toContain(
        '"waiting":',
      );
    });
  }
});

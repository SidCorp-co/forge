import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { UNANSWERED_ASKS_TOOL } from '../../src/support/master-voice-asked.js';
import {
  carryCoreNotesToMasters,
  moveCheckNoticesToTheirProjects,
} from '../../src/support/master-voice-notes.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { STALE_NOTES_TOOL } from '../../src/support/master-voice-stale.js';
import { OWNER_WAIT_TOOL } from '../../src/support/owner-wait-surface.js';
import { roomById } from '../../src/support/store.js';
import { createTestProject, rows } from '../helpers/factories.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-notes.ts
// @direct-test-of packages/core/src/support/promise-watch.ts

// ISS-2327 c5 (FB-1633): an owner-wait notice recorded for getcontent in Forge-Communicate's new thread
// "Technical · GetContent" was owed to forge, because its link's address (forge-dev.sidcorp.co) names forge
// before getcontent and no master had posted in the thread to decide it.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let A = ''; // the room's home project, whose slug the link's address carries
let C = ''; // getcontent, which the room's binding also voices
let slugA = '';
let rec = '';
const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

async function note(thread: string, text: string, extra: object, at: Date, tool?: string) {
  const [r] = await rows<{ id: string }>(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, external_id, created_at)
        VALUES (${rec}::uuid, ${A}::uuid, ${thread}, 'message_in', 'core', ${tool ?? null},
                ${JSON.stringify({ note: text, ...extra })}::jsonb, ${`note:${Math.random()}`}, ${sqlTimestamp(at)})
        RETURNING id`,
  );
  return String(r?.id);
}
const waitText = () =>
  `A wait on the owner has stood a while, and no ask of it in this thread is on record.\n1. Approve the serp key — https://${slugA}-dev.sidcorp.co/projects/getcontent/approvals`;
const ownerWait = (thread: string, at: Date) =>
  note(thread, waitText(), { wait: `q-${thread}`, round: 1, for: C }, at, OWNER_WAIT_TOOL);
const carry = async () => carryCoreNotesToMasters((await roomById(rec)) as never);
const owedTexts = async (p: string) => (await roomMessagesOwed(p)).map((m) => m.text).sort();
const clear = () => db.execute(sql`DELETE FROM support_actions WHERE room_id = ${rec}::uuid`);
const wakesOf = async (id: string) =>
  (
    await rows<{ project: string }>(
      sql`SELECT payload->>'projectId' AS project FROM pipeline_outbox WHERE type = 'roomAsk.asked' AND payload->>'askId' = ${id}`,
    )
  ).map((r) => r.project);
/** An owner-wait notice an earlier carry handed to the home project's master. */
async function misplaced(thread: string, at: Date) {
  const id = await ownerWait(thread, at);
  await db.execute(
    sql`UPDATE support_actions SET delivered_at = now(), output = ${JSON.stringify({ voiced: { projects: [A], basis: 'named' } })}::jsonb WHERE id = ${id}::uuid`,
  );
  return id;
}

beforeAll(async () => {
  await w.start();
  const chat = w.chat as NonNullable<typeof w.chat>;
  A = w.projectId;
  const [home] = await rows<{ slug: string; org_id: string }>(
    sql`SELECT slug, org_id FROM projects WHERE id = ${A}::uuid`,
  );
  slugA = String(home?.slug);
  C = (await createTestProject(w.ownerId, { orgId: String(home?.org_id), name: 'Get Content' })).id;
  await db.execute(sql`UPDATE projects SET slug = 'getcontent' WHERE id = ${C}::uuid`);
  await w.bindTarget({ rids: [chat.rid], masterVoice: { projects: [slugA, 'getcontent'] } });
  for (let i = 0; i < 60 && !rec; i++) {
    const [r] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${A}::uuid`,
    );
    if (r) rec = r.id;
    else await new Promise((ok) => setTimeout(ok, 500));
  }
  expect(rec).not.toBe('');
}, 150_000);

afterAll(() => w.stop());

describe('ISS-2327 c5: a fact recorded for a named project is owed to that project, never guessed from its words', () => {
  it('owes the owner-wait notice of Technical · GetContent, a thread no master posted in, to getcontent alone', async () => {
    await clear();
    const id = await ownerWait('Technical · GetContent', ago(10 * MIN));
    // a promised issue's result recorded for getcontent, its words naming the home project first
    const promised = await note(
      'Technical · GetContent',
      `${slugA} asked: getcontent ISS-9 reached production`,
      { for: C },
      ago(9 * MIN),
    );
    expect((await carry()).sort()).toEqual([id, promised].sort());
    expect((await owedTexts(C)).length).toBe(2);
    expect(await owedTexts(A)).toEqual([]);
    expect(await wakesOf(id)).toEqual([C]);
    expect(await wakesOf(promised)).toEqual([C]);
  });

  it('owes a digest recorded for the room’s own project to it, whatever project its words name first', async () => {
    await clear();
    const asks = await note(
      'Technical · Home',
      'Unanswered asks of getcontent’s room',
      { asks: ['x'] },
      ago(10 * MIN),
      UNANSWERED_ASKS_TOOL,
    );
    const stale = await note(
      'Technical · Home',
      'getcontent notes past a week',
      { notes: ['y'] },
      ago(9 * MIN),
      STALE_NOTES_TOOL,
    );
    expect((await carry()).sort()).toEqual([asks, stale].sort());
    expect((await owedTexts(A)).length).toBe(2);
    expect(await owedTexts(C)).toEqual([]);
  });

  it('moves a notice still owed to the wrong master to its project, keeping its age, and wakes only that master', async () => {
    await clear();
    const at = ago(3 * 60 * MIN);
    const id = await misplaced('Technical · GetContent 2', at);
    expect(await moveCheckNoticesToTheirProjects()).toEqual([id]);
    expect(await moveCheckNoticesToTheirProjects()).toEqual([]);
    expect(await owedTexts(A)).toEqual([]);
    const [owed] = await roomMessagesOwed(C);
    expect(owed?.id).toBe(id);
    expect(owed?.createdAt.getTime()).toBe(at.getTime());
    expect(await wakesOf(id)).toEqual([C]);
  });

  it('leaves a misplaced notice already answered in its thread, or whose wait was settled, where it is, raising nobody', async () => {
    await clear();
    const answeredId = await misplaced('Technical · GetContent 3', ago(3 * 60 * MIN));
    await db.execute(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
          VALUES (${rec}::uuid, ${A}::uuid, 'Technical · GetContent 3', 'routed', 'session', 'master_post', '{"text":"x"}'::jsonb, ${sqlTimestamp(ago(2 * 60 * MIN))})`,
    );
    const [q] = await rows<{ id: string }>(
      sql`INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps, about)
          VALUES (gen_random_uuid(), ${C}::uuid, 'answered', 'human', '[]'::jsonb, '{}'::jsonb) RETURNING id`,
    );
    const [c] = await rows<{ id: string }>(
      sql`INSERT INTO cases (project_id, title, state, opened_by_role, outcome, resolved_at)
          VALUES (${C}::uuid, 'a case', 'resolved', 'master', 'done', now()) RETURNING id`,
    );
    const settled: string[] = [];
    for (const [thread, wait] of [
      ['Technical · GetContent 4', String(q?.id)],
      ['Technical · GetContent 5', `case:${c?.id}`],
    ] as const) {
      const id = await misplaced(thread, ago(3 * 60 * MIN));
      await db.execute(
        sql`UPDATE support_actions SET input = jsonb_set(input, '{wait}', to_jsonb(${wait}::text)) WHERE id = ${id}::uuid`,
      );
      settled.push(id);
    }
    expect(await moveCheckNoticesToTheirProjects()).toEqual([]);
    expect(await owedTexts(C)).toEqual([]);
    for (const id of [answeredId, ...settled]) expect(await wakesOf(id)).toEqual([]);
  });
});

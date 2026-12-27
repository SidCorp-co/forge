import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { retractBacklogBlocks } from '../../src/support/master-voice-backlog.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { voicedSibling } from '../helpers/support-reach.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/drizzle/migrations/0804_the_97_rows_the_backlog_sweep_stripped_that_nobody_answered_are_owed_again.sql
// @direct-test-of packages/core/drizzle/migrations/0805_the_97_rows_the_backlog_sweep_stripped_that_a_reply_answered_are_restored_retracted.sql
//
// ISS-2207: 0804 restores the stripped rows no reply follows, owed again; 0805 the rest, retracted.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let roomId = '';
let OTHER = '';
const MIN = 60_000;
const SWEEP = '2026-12-24T13:08:11Z';
const T0 = Date.now() - 60 * MIN;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();

const migration = (file: string) =>
  readFileSync(new URL(`../../drizzle/migrations/${file}`, import.meta.url), 'utf8').split(
    '--> statement-breakpoint',
  )[1] as string;
const M0804 = '0804_the_97_rows_the_backlog_sweep_stripped_that_nobody_answered_are_owed_again.sql';
const M0805 =
  '0805_the_97_rows_the_backlog_sweep_stripped_that_a_reply_answered_are_restored_retracted.sql';

/** A stripped member message: placed by the receiver, no `voiced` key, its 13:08Z wake in the outbox. */
async function stripped(o: {
  thread: string;
  text: string;
  min: number;
  author?: string;
  wakes?: string[];
  sweptAt?: string;
}): Promise<string> {
  const [row] = await rows<{ id: string }>(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, created_at)
    VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread}, 'message_in', 'member', ${o.author ?? 'u-owner'}, 'someone',
            ${JSON.stringify({ text: o.text })}::jsonb,
            ${JSON.stringify({ receiver: { state: 'placed', attempt: 1 } })}::jsonb,
            ${`ext-${o.thread}-${o.min}`}, ${at(o.min)}::timestamptz) RETURNING id`);
  const id = String(row?.id);
  for (const project of o.wakes ?? [w.projectId]) {
    await db.execute(sql`INSERT INTO pipeline_outbox (type, payload, created_at)
      VALUES ('roomAsk.asked', ${JSON.stringify({ askId: id, projectId: project })}::jsonb, ${o.sweptAt ?? SWEEP}::timestamptz)`);
  }
  return id;
}

const follow = async (
  thread: string,
  min: number,
  kind: 'master' | 'report' | 'reply' | 'elsewhere' | 'person',
  project = w.projectId,
  answers?: string[],
): Promise<string> => {
  const [row] =
    kind === 'person'
      ? await rows<{ id: string }>(sql`
          INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, input, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'message_in', 'member', 'u-someone-else',
                  '{"text":"i can help"}'::jsonb, ${at(min)}::timestamptz) RETURNING id`)
      : await rows<{ id: string }>(sql`
          INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
          VALUES (${roomId}::uuid, ${project}::uuid, ${thread},
                  ${kind === 'reply' ? 'reply' : 'routed'}, 'session',
                  ${kind === 'elsewhere' ? 'answered_elsewhere' : kind === 'reply' ? null : 'master_post'},
                  ${JSON.stringify(kind === 'report' ? { report: 'daily' } : { text: 'x', ...(answers ? { answers } : {}) })}::jsonb, ${at(min)}::timestamptz)
          RETURNING id`);
  return String(row?.id);
};

const voicedOf = async (id: string) =>
  (
    await rows<{ voiced: Record<string, unknown> | null }>(
      sql`SELECT output->'voiced' AS voiced FROM support_actions WHERE id = ${id}::uuid`,
    )
  )[0]?.voiced ?? null;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [home] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [String(home?.slug)] },
  });
  const [r] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
  );
  roomId = String(r?.id);
  OTHER = (await createTestProject(w.ownerId, { name: 'Other Test' })).id;
}, 120_000);

afterAll(() => w.stop());

describe('ISS-2207: migrations 0804 and 0805 restore the stripped voiced blocks by what followed each message', () => {
  it('restores the unanswered ones owed, the answered ones retracted naming the answering row, and leaves the rest', async () => {
    const owed = await stripped({ thread: 'S1', text: 'nobody answered', min: 1 });
    const reportOnly = await stripped({ thread: 'S2', text: 'only a report followed', min: 1 });
    await follow('S2', 5, 'report');
    const byMaster = await stripped({ thread: 'S3', text: 'its master answered', min: 1 });
    const masterPost = await follow('S3', 5, 'master');
    const byReply = await stripped({ thread: 'S4', text: 'the room agent answered', min: 1 });
    const reply = await follow('S4', 5, 'reply');
    const byOtherMaster = await stripped({
      thread: 'S5',
      text: 'another project answered',
      min: 1,
    });
    const otherMaster = await follow('S5', 5, 'master', OTHER);
    const byPerson = await stripped({ thread: 'S6', text: 'a person replied', min: 1 });
    const person = await follow('S6', 5, 'person');
    const twoProjects = await stripped({
      thread: 'S7',
      text: 'woken for two',
      min: 1,
      wakes: [w.projectId, OTHER],
    });
    const intact = await stripped({ thread: 'S8', text: 'never stripped', min: 1 });
    const elsewhere = await voicedSibling(w, roomId);
    await db.execute(
      sql`UPDATE support_actions SET output = output || ${JSON.stringify({ voiced: { projects: [elsewhere], basis: 'only' } })}::jsonb WHERE id = ${intact}::uuid`,
    );
    const outside = await stripped({
      thread: 'S9',
      text: 'woken outside the window',
      min: 1,
      sweptAt: '2026-12-24T13:11:00Z',
    });

    await db.execute(sql.raw(migration(M0804)));
    for (const id of [owed, reportOnly, twoProjects]) {
      const v = await voicedOf(id);
      expect(v, id).toMatchObject({
        backlog: true,
        basis: 'reconstructed',
        note: 'restored ISS-2207, basis lost',
      });
      expect(v?.retracted, id).toBeUndefined();
    }
    expect((await voicedOf(owed))?.projects).toEqual([w.projectId]);
    expect((await voicedOf(twoProjects))?.projects).toEqual([w.projectId, OTHER].sort());
    for (const id of [byMaster, byReply, byOtherMaster, byPerson, outside]) {
      expect(await voicedOf(id), id).toBeNull();
    }
    expect(await voicedOf(intact)).toEqual({ projects: [elsewhere], basis: 'only' });

    await db.execute(sql.raw(migration(M0805)));
    const retracted = async (id: string) =>
      (await voicedOf(id))?.retracted as { issue: string; reason: string; answeredBy: string };
    expect(await retracted(byMaster)).toMatchObject({ issue: 'ISS-2207', answeredBy: masterPost });
    expect((await retracted(byMaster)).reason).toContain('a master of a project it was voiced to');
    for (const [id, by] of [
      [byReply, reply],
      [byOtherMaster, otherMaster],
      [byPerson, person],
    ] as const) {
      expect(await retracted(id), id).toMatchObject({ issue: 'ISS-2207', answeredBy: by });
      expect((await retracted(id)).reason).toContain('another reply followed');
      expect(await voicedOf(id)).toMatchObject({ basis: 'reconstructed', backlog: true });
    }
    expect((await voicedOf(owed))?.retracted).toBeUndefined();
    expect(await voicedOf(outside)).toBeNull();
    expect(await voicedOf(intact)).toEqual({ projects: [elsewhere], basis: 'only' });
    const listed = (await roomMessagesOwed(w.projectId)).map((m) => m.id);
    expect(listed).toContain(owed);
    expect(listed).not.toContain(byMaster);
    expect(listed).not.toContain(byReply);
  });
});

describe("ISS-2193: a member's message answers no one", () => {
  const owedIds = async () => (await roomMessagesOwed(w.projectId)).map((m) => m.id);

  it('keeps a message owed when only a teammate wrote after it; a master post naming it settles it', async () => {
    const asked = await stripped({ thread: 'M1', text: 'a teammate wrote next', min: 1 });
    const settled = await stripped({ thread: 'M2', text: 'a master answered', min: 1 });
    for (const id of [asked, settled]) {
      await db.execute(
        sql`UPDATE support_actions SET output = output || ${JSON.stringify({ voiced: { projects: [w.projectId], backlog: false, basis: 'placed' } })}::jsonb WHERE id = ${id}::uuid`,
      );
    }
    await follow('M1', 5, 'person');
    await follow('M2', 5, 'person');
    await follow('M2', 8, 'master', w.projectId, [settled]);
    const listed = await owedIds();
    expect(listed).toContain(asked);
    expect(listed).not.toContain(settled);
  });

  it('the boot sweep does not take back a restored row for its age', async () => {
    const old = await stripped({ thread: 'M6', text: 'restored a day ago', min: -1500 });
    await db.execute(
      sql`UPDATE support_actions SET output = output || ${JSON.stringify({ voiced: { projects: [w.projectId], backlog: true, basis: 'reconstructed', note: "restored ISS-2193, a member's message answers no one" } })}::jsonb WHERE id = ${old}::uuid`,
    );
    await retractBacklogBlocks();
    expect((await voicedOf(old))?.retracted).toBeUndefined();
  });
});

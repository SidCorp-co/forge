import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/drizzle/migrations/0804_the_97_rows_the_backlog_sweep_stripped_that_nobody_answered_are_owed_again.sql
// @direct-test-of packages/core/drizzle/migrations/0805_the_97_rows_the_backlog_sweep_stripped_that_a_reply_answered_are_restored_retracted.sql
//
// ISS-2207: 97 messages lost their whole `voiced` block to the 13:08Z sweep's `retractBacklogBlocks`. The oracle
// (roto's read) names them by their 13:08Z `roomAsk.asked` outbox events. 0804 restores the ones no reply of any
// kind follows, owed again; 0805 restores the rest retracted, naming the answering row. A row that was not stripped,
// or whose events lie outside the window, is left alone.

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
                  ${JSON.stringify(kind === 'report' ? { report: 'daily' } : { text: 'x' })}::jsonb, ${at(min)}::timestamptz)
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
    await db.execute(
      sql`UPDATE support_actions SET output = output || '{"voiced":{"projects":["x"],"basis":"only"}}'::jsonb WHERE id = ${intact}::uuid`,
    );
    const outside = await stripped({
      thread: 'S9',
      text: 'woken outside the window',
      min: 1,
      sweptAt: '2026-12-24T13:11:00Z',
    });

    await db.execute(sql.raw(migration(M0804)));
    // 0804: the two nobody answered (a report answers no one) are owed again, marked reconstructed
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
    // the answered ones wait for 0805, and nothing else was touched
    for (const id of [byMaster, byReply, byOtherMaster, byPerson, outside]) {
      expect(await voicedOf(id), id).toBeNull();
    }
    expect(await voicedOf(intact)).toEqual({ projects: ['x'], basis: 'only' });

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
    // 0805 left the owed ones as 0804 made them, and the untouched rows untouched
    expect((await voicedOf(owed))?.retracted).toBeUndefined();
    expect(await voicedOf(outside)).toBeNull();
    expect(await voicedOf(intact)).toEqual({ projects: ['x'], basis: 'only' });
    // the restored owed row is on the master's owed read again; a retracted one is not
    const listed = (await roomMessagesOwed(w.projectId)).map((m) => m.id);
    expect(listed).toContain(owed);
    expect(listed).not.toContain(byMaster);
    expect(listed).not.toContain(byReply);
  });
});

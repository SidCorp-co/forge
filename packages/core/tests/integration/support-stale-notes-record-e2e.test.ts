import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { escalateStaleNotes } from '../../src/support/master-voice-stale.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  rows,
} from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-stale.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let A = '';
let recA = '';
const DAY = 24 * 60 * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

const clear = () => db.execute(sql`DELETE FROM support_actions WHERE room_id = ${recA}::uuid`);
const row = async (id: string) =>
  (
    await rows<{ output: Record<string, unknown> | null }>(
      sql`SELECT output FROM support_actions WHERE id = ${id}::uuid`,
    )
  )[0];

async function noteWith(room: string, thread: string, text: string, extra: object, at: Date) {
  const [r] = await rows<{ id: string }>(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id, created_at)
        VALUES (${room}::uuid, (SELECT project_id FROM support_rooms WHERE id = ${room}::uuid), ${thread}, 'message_in', 'core',
                ${JSON.stringify({ note: text, ...extra })}::jsonb, ${`note:${room}:${text}`}, ${sqlTimestamp(at)})
        RETURNING id`,
  );
  return String(r?.id);
}

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  A = w.projectId;
  await w.bindTarget({ rids: [chat.rid], support: { readers: 'users' } });
  for (let i = 0; i < 60 && !recA; i++) {
    const [r] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${A}::uuid`,
    );
    if (r) recA = r.id;
    else await new Promise((ok) => setTimeout(ok, 500));
  }
  await w.bindSharedRoom({ settle: false });
}, 150_000);

afterAll(() => w.stop());

// The false 7-day notice of 2026-12-27 (ec635d14): two facts citing questions answered on 2026-12-20, one on a closed issue,
// were told to the owner as unanswered because their threads were silent, and handed to a project binding neither room.
describe('ISS-2288: a stale fact is told only where its record still waits, and only to a project binding its room', () => {
  async function question(status: string, issueStatus: string | null): Promise<string> {
    const issue = issueStatus
      ? (
          await createTestIssue(A, w.ownerId, 9000 + Math.floor(Math.random() * 900), {
            status: issueStatus,
            createdAt: ago(30 * DAY),
            mergedAt: issueStatus === 'closed' ? ago(8 * DAY) : null,
          })
        ).id
      : null;
    const [q] = await rows<{ id: string }>(
      sql`INSERT INTO agent_questions (id, project_id, issue_id, status, blocker_kind, steps, about)
          VALUES (gen_random_uuid(), ${A}::uuid, ${issue}::uuid, ${status}, 'human',
                  ${JSON.stringify([{ round: 1, prompt: 'which way?', askedAt: ago(9 * DAY).toISOString(), answerShape: 'free_text', needed: 'x' }])}::jsonb, '{}'::jsonb)
          RETURNING id`,
    );
    return String(q?.id);
  }
  const staleVoiced = async (text: string, extra: object, to: string) => {
    const id = await noteWith(recA, `STALE-${text}`, text, extra, ago(8 * DAY));
    await db.execute(
      sql`UPDATE support_actions SET output = ${JSON.stringify({ voiced: { projects: [to], basis: 'only' } })}::jsonb WHERE id = ${id}::uuid`,
    );
    return id;
  };

  it('reads the cited question first: answered, or asked on a closed issue, is no wait and is told to nobody', async () => {
    await clear();
    const answeredQ = await staleVoiced(
      'cites an answered question',
      { forgeQuestion: await question('answered', null), round: 1 },
      A,
    );
    const closedIssue = await staleVoiced(
      'cites a question of a closed issue',
      { forgeQuestion: await question('open', 'closed'), round: 1 },
      A,
    );
    const waitOnClosed = await staleVoiced(
      'a wait on a question of a closed issue',
      { wait: await question('open', 'closed') },
      A,
    );
    const stillOpen = await staleVoiced(
      'cites a question still open',
      { forgeQuestion: await question('open', 'open'), round: 1 },
      A,
    );
    expect(await escalateStaleNotes()).toEqual([stillOpen]);
    for (const id of [answeredQ, closedIssue, waitOnClosed])
      expect((await row(id))?.output?.escalated, id).toBeUndefined();
    const digests = await rows<{ note: string }>(
      sql`SELECT input->>'note' AS note FROM support_actions WHERE tool = 'stale_notes_escalation' AND created_at > now() - interval '1 minute'`,
    );
    expect(digests.map((d) => d.note).join('\n')).not.toMatch(/answered question|closed issue/);
  });

  it('hands a fact voiced to a project binding neither room to the project whose binding names the room', async () => {
    await clear();
    const [home] = await rows<{ org_id: string }>(
      sql`SELECT org_id FROM projects WHERE id = ${A}::uuid`,
    );
    const mail = (
      await createTestProject(w.ownerId, { orgId: String(home?.org_id), name: 'Unbound Mail' })
    ).id;
    await addProjectMember(mail, w.ownerId, 'owner');
    const id = await staleVoiced('voiced to a project binding no room', {}, mail);
    expect(await escalateStaleNotes()).toEqual([id]);
    const [digest] = await rows<{ for: string | null; project_id: string }>(
      sql`SELECT input->>'for' AS for, project_id FROM support_actions
           WHERE tool = 'stale_notes_escalation' AND input->'notes' @> to_jsonb(${id}::text)`,
    );
    expect(digest, 'one digest holds it').toBeTruthy();
    expect(digest?.for ?? digest?.project_id).not.toBe(mail);
    expect(digest?.for ?? digest?.project_id).toBe(A);
  });
});

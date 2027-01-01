import { recordAction } from '@forge/contracts/record-events';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { createTestIssue, rows } from '../helpers/factories.js';
import type { Member, StandInRocketChat } from '../helpers/support-chat-server.js';
import type { TreeCall } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/hold-waiter-owed.ts
// @direct-test-of packages/core/src/issues/hold-waiters.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/receiver.ts
// ISS-2288 c179 (FB-1897): sidchat ISS-744's hold waited on Jarvis, whose @babo report the receiver set on a fact.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let A = '';
let HOLD = '';
const jarvis: Member = { userId: 'u-jarvis', username: 'jarvis' };
const INSTALLED = 'APK mergek18 XONG và ĐÃ CÀI LÊN .30';

const ok = (out: Record<string, unknown>) => expect(out.isError, JSON.stringify(out)).toBe(false);

/** The receiver as the live one read Jarvis's report: a statement, set on a fact of A. */
const placeAsFact = async (
  turn: { place: { id: string; thread: string }[] },
  tree: TreeCall,
): Promise<void> => {
  for (const m of turn.place)
    ok(
      await tree(
        'place',
        {
          message: m.id,
          acts: [
            { act: 'open', kind: 'fact', statement: 'The APK is merged and on .30', project: A },
          ],
        },
        undefined,
        m.thread,
      ),
    );
};

async function rowOf(messageId: string): Promise<string> {
  await expect
    .poll(
      async () =>
        (
          await rows<{ state: string | null }>(
            sql`SELECT output->'receiver'->>'state' AS state FROM support_actions WHERE kind = 'message_in' AND external_id = ${messageId}`,
          )
        )[0]?.state,
      { timeout: 20_000 },
    )
    .toBe('placed');
  const [row] = await rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE kind = 'message_in' AND external_id = ${messageId}`,
  );
  return String(row?.id);
}

const wakes = async (row: string) =>
  (
    await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pipeline_outbox WHERE type = 'roomAsk.asked' AND payload->>'askId' = ${row} AND payload->>'projectId' = ${A}`,
    )
  )[0]?.n;

const owedIds = async () => (await roomMessagesOwed(A)).map((m) => m.id);

const decide = (issueId: string, decision: string) =>
  db.execute(sql`
    INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload)
    VALUES (${issueId}::uuid, 'user', ${w.ownerId}::uuid, 'agent', ${recordAction('decision')},
            ${JSON.stringify({
              fields: [
                { key: 'decision', value: decision },
                { key: 'why', value: 'the build is judged on the device once it is installed' },
              ],
            })}::jsonb)`);

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  A = w.projectId;
  const [home] = await rows<{ slug: string }>(sql`SELECT slug FROM projects WHERE id = ${A}::uuid`);
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [String(home?.slug)] },
  });
  HOLD = (await createTestIssue(A, w.ownerId, 744, { status: 'on_hold', createdAt: new Date() }))
    .id;
  await decide(HOLD, 'waits on Jarvis: merged APK on .30');
  w.box.receiverModel = placeAsFact;
}, 120_000);

afterAll(() => w.stop());

describe('ISS-2288 c179: a message to the master from whom its hold waits on is owed, however it was placed', () => {
  it('owes Jarvis’s @bot report the ISS-744 hold waits on, and wakes the master once (red before: an exchange, owed to none)', async () => {
    const row = await rowOf(await chat.say(jarvis, `@supportbot ... ${INSTALLED}`));
    expect(await owedIds()).toContain(row);
    expect(await wakes(row)).toBe(1);
  });

  it('leaves the same report from someone the hold does not wait on an exchange, owed to none', async () => {
    const row = await rowOf(await chat.say(chat.bob, `@supportbot ... ${INSTALLED}`));
    expect(await owedIds()).not.toContain(row);
    expect(await wakes(row)).toBe(0);
  });

  it('leaves Jarvis’s report that mentions no bot an exchange, owed to none', async () => {
    const row = await rowOf(await chat.say(jarvis, INSTALLED));
    expect(await owedIds()).not.toContain(row);
    expect(await wakes(row)).toBe(0);
  });

  it('owes nothing once the hold’s date has passed', async () => {
    await decide(HOLD, 'waits on Jarvis: merged APK on .30');
    await db.execute(
      sql`UPDATE activity_log SET payload = jsonb_set(payload, '{fields}', payload->'fields' || '[{"key":"until","value":"2020-01-01"}]'::jsonb)
           WHERE id = (SELECT id FROM activity_log WHERE issue_id = ${HOLD}::uuid ORDER BY created_at DESC, id DESC LIMIT 1)`,
    );
    const past = await rowOf(await chat.say(jarvis, `@supportbot ${INSTALLED} again`));
    expect(await owedIds()).not.toContain(past);
    expect(await wakes(past)).toBe(0);
  });
});

describe('ISS-2288 c179: a message to the master from whom its open room promise waits on is owed, as a hold’s is', () => {
  let promise = '';
  beforeAll(async () => {
    await db.execute(sql`UPDATE issues SET archived_at = now() WHERE id = ${HOLD}::uuid`);
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${A}::uuid`,
    );
    const [row] = await rows<{ id: string }>(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input)
      VALUES (${String(room?.id)}::uuid, ${A}::uuid, 'promise-thread', 'routed', 'session', 'master_promise',
              ${JSON.stringify({
                what: 'tell the team the build works on .30; waits on Jarvis: merged APK on .30',
                by: 'master',
                voice: 'master',
                dueAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
                for: A,
              })}::jsonb)
      RETURNING id`);
    promise = String(row?.id);
  });

  it('owes Jarvis’s @bot report with no hold standing, and wakes the master once (red before: owed to none, woke nobody)', async () => {
    const row = await rowOf(await chat.say(jarvis, `@supportbot ... ${INSTALLED} (promise)`));
    expect(await owedIds()).toContain(row);
    expect(await wakes(row)).toBe(1);
  });

  it('owes the same report from someone else, or from Jarvis with no mention, to nobody', async () => {
    const bob = await rowOf(await chat.say(chat.bob, `@supportbot ... ${INSTALLED} (bob)`));
    const plain = await rowOf(await chat.say(jarvis, `${INSTALLED} (no mention)`));
    expect(await owedIds()).not.toContain(bob);
    expect(await owedIds()).not.toContain(plain);
    expect(await wakes(bob)).toBe(0);
    expect(await wakes(plain)).toBe(0);
  });

  it('owes nothing once the promise is settled', async () => {
    await db.execute(
      sql`UPDATE support_actions SET output = jsonb_build_object('released', jsonb_build_object('by', 'master', 'at', now()::text, 'reason', 'kept')) WHERE id = ${promise}::uuid`,
    );
    const late = await rowOf(await chat.say(jarvis, `@supportbot ${INSTALLED} (settled)`));
    expect(await owedIds()).not.toContain(late);
    expect(await wakes(late)).toBe(0);
  });
});

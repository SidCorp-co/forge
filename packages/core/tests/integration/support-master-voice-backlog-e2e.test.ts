import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import {
  BACKLOG_LOOKBACK_MS,
  carryVoicedRoomBacklogs,
} from '../../src/support/master-voice-backlog.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { untilReceived } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-backlog.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/rooms.ts
//
// ISS-1885 (REQ-128 BC-14): a member message the room's old bot never answered before its binding
// converted is owed to the master as a new one is; an answered one is not; a second run adds nothing.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const owedTexts = async () => (await roomMessagesOwed(w.projectId)).map((m) => m.text).sort();
// what was carried is read from the rows themselves: the owed read filters the answered and the old on its own
const carriedTexts = async () =>
  (
    await rows<{ text: string }>(
      sql`SELECT input->>'text' AS text FROM support_actions
           WHERE kind = 'message_in' AND project_id = ${w.projectId}::uuid AND output ? 'voiced'
           ORDER BY created_at`,
    )
  ).map((r) => r.text);

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  await w.bind();
}, 120_000);

afterAll(() => w.stop());

describe('a binding converting with messages its old bot left', () => {
  const OLD = 'Đơn 7 chưa thấy hàng, bot chưa trả lời.';
  const ANSWERED = 'Đơn 8 đã nhận, cảm ơn.';
  const TOO_OLD = 'Tin nhắn cũ hơn bốn ngày.';

  it('seeds an unanswered message, an answered one and one past the look-back', async () => {
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
    );
    const unanswered = await chat.say(chat.bob, OLD);
    const answered = await chat.say(chat.bob, ANSWERED);
    const stale = await chat.say(chat.bob, TOO_OLD);
    await settleOutbox();
    await expect
      .poll(
        async () =>
          (
            await rows(
              sql`SELECT 1 FROM support_actions WHERE room_id = ${room?.id}::uuid AND kind = 'message_in'`,
            )
          ).length,
        { timeout: 20_000 },
      )
      .toBeGreaterThanOrEqual(3);
    // the carry reads what the receiver placed, so the seed waits for it to place all three
    await untilReceived();
    await rows(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input)
          VALUES (${room?.id}::uuid, ${w.projectId}::uuid, ${answered}, 'reply', 'session', 'reply', '{"text":"ok"}'::jsonb)`,
    ).catch(() => undefined);
    await rows(
      sql`UPDATE support_actions SET created_at = now() - ${`${BACKLOG_LOOKBACK_MS / 1000 + 3600} seconds`}::interval
           WHERE room_id = ${room?.id}::uuid AND thread = ${stale} AND kind = 'message_in'`,
    );
    expect(unanswered).not.toBe(answered);
  });

  it('converts, and only the unanswered message inside the look-back is owed', async () => {
    const [row] = await rows<{ slug: string }>(
      sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
    );
    const saved = await w.retarget({ masterVoice: { projects: [String(row?.slug)] } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await settleOutbox();
    await expect.poll(owedTexts, { timeout: 20_000 }).toEqual([OLD]);
    expect(await carriedTexts()).toEqual([OLD]);
  });

  it('a second run carries nothing more, and the owed list is unchanged', async () => {
    expect(await carryVoicedRoomBacklogs()).toBe(0);
    expect(await owedTexts()).toEqual([OLD]);
    expect(await carriedTexts()).toEqual([OLD]);
  });
});

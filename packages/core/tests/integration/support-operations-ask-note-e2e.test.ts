import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { askSession } from '../../src/support/room-session-ask-note.js';
import { readThread } from '../../src/support/service.js';
import { insertAction, type RoomRow, roomsOfProject } from '../../src/support/store.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/room-session-ask-note.ts
// @direct-test-of packages/core/src/support/operations-thread-read.ts
//
// ISS-1726 criterion 3: an operations room's thread holds a member message and a reply; the keeper's
// ask for that message names its writer, time and text, and the thread read serves the reply too.
// Without the note's excerpt, or without the room-record read, each assertion goes red.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let room: RoomRow;
const THREAD = 'opsThreadAsk1';
const MESSAGE = 'opsMsgAsk1';

beforeAll(async () => {
  await w.start();
  const chat = w.chat as StandInRocketChat;
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: {
      serverUrl: chat.serverUrl,
      role: {
        name: 'babo',
        persona: 'You are Babo, the Forge team assistant for delivery.',
        grants: ['read'],
      },
    },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId: w.projectId,
        role: 'service',
        target: { provider: 'rocketchat', rids: [chat.rid], operations: { scope: 'forge' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  w.rcConnectionId = String((rc.body.connection as { id: string }).id);
  await settleOutbox();
  await w.settleWarm();
  const [declared] = await roomsOfProject(w.projectId);
  if (!declared) throw new Error('the operations room was not declared');
  room = declared;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: THREAD,
    kind: 'message_in',
    actorKind: 'member',
    actorKey: 'u-tuyen',
    actorLabel: 'tuyen',
    externalId: MESSAGE,
    input: { text: 'Release này bao giờ lên production vậy anh?' },
  });
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: THREAD,
    kind: 'message_in',
    actorKind: 'member',
    actorKey: 'u-levy',
    actorLabel: 'levy',
    externalId: 'opsReplyAsk1',
    input: { text: 'Em cũng đang chờ, nhờ anh xem giúp.' },
  });
}, 120_000);
afterAll(() => w.stop());

describe('the keeper ask in an operations room (ISS-1726)', () => {
  it('carries the stale message writer, time and text in the note it hands the session', async () => {
    await askSession(
      room,
      {
        kind: 'ask',
        detail: 'stands',
        standing: new Date().toISOString(),
        thread: THREAD,
        message: MESSAGE,
        alsoStanding: [],
      },
      10,
      'session-x',
    );
    const [ask] = await rows<{ note: string }>(sql`
      SELECT input->>'note' AS note FROM support_actions
       WHERE room_id = ${room.id}::uuid AND tool = 'room_session_ask' AND thread = ${THREAD}`);
    expect(ask?.note).toContain('written by tuyen at ');
    expect(ask?.note).toContain('Release này bao giờ lên production vậy anh?');
  });

  it('serves the thread the ask names with the member reply', async () => {
    const read = await readThread(room, THREAD);
    expect(read.ok, JSON.stringify(read)).toBe(true);
    const lines = read.ok ? read.value : [];
    expect(lines.map((l) => [l.id, l.from, l.text])).toEqual([
      [MESSAGE, 'tuyen', 'Release này bao giờ lên production vậy anh?'],
      ['opsReplyAsk1', 'levy', 'Em cũng đang chờ, nhờ anh xem giúp.'],
    ]);
  });
});

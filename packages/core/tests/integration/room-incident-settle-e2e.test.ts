// ISS-2283 c137 (FB-1892, FB-1706): agenfold incident 2fc2428b quoted two people talking to each other
// (agentPosts []) in a room its binding c944ab35 no longer names, and arrived in every master brief.
// @direct-test-of packages/core/src/support/room-incident-settle.ts
// @direct-test-of packages/core/src/support/room-incident-store.ts
// @direct-test-of packages/core/src/support/room-incident-note.ts
// @direct-test-of packages/core/src/support/room-incident-word.ts
// @direct-test-of packages/core/src/masters/owed-room-incidents.ts
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/index.js';
import { readRoomIncidents, roomIncidentsLine } from '../../src/masters/owed-room-incidents.js';
import { api } from '../helpers/api.js';
import { createTestDevice, rows } from '../helpers/factories.js';
import { boxToken } from '../helpers/preview-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

type Incident = {
  id: string;
  state: string;
  pauses: boolean;
  careful: boolean;
  agentPosts: unknown[];
  settled: { reason: string; by: string | null } | null;
  quotes: { messageId: string | null }[];
};

const w = new SupportWorld();
let chat: StandInRocketChat;
let agent = '';
const base = () => `/api/projects/${w.projectId}/support/room-incidents`;
const incidents = async () => (await api(w.owner, 'GET', base())).body.incidents as Incident[];
const line = async () => roomIncidentsLine(await readRoomIncidents(w.projectId));
const recorded = (id: string) =>
  expect
    .poll(
      async () => (await rows(sql`SELECT 1 FROM support_actions WHERE external_id = ${id}`)).length,
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);
const complaint = async (id: string): Promise<Incident> => {
  const made = await api(agent, 'POST', base(), {
    rid: chat.rid,
    signal: 'complaint',
    messages: [id],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as Incident;
};
const settle = (id: string, body: Record<string, unknown>) =>
  api(agent, 'POST', `${base()}/${id}/settle`, body);
const REASON =
  'The two quotes are yenph and chuongld telling each other where to send a file; the agent posted nothing in this thread.';

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [home] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({
    rids: [chat.rid],
    masterVoice: { projects: [String(home?.slug)], readers: 'users' },
  });
  agent = await boxToken(w.ownerId, await createTestDevice(w.ownerId));
  await rows(sql`
    INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
    VALUES ('rocketchat', ${namespaceFromServerUrl(chat.serverUrl)}, ${chat.alice.userId}, 'alice', ${w.ownerId}, 'channel_email_match')`);
});

afterAll(() => w.stop());

describe('a master settles a room incident as not about its agent (c137)', () => {
  let incident: Incident;
  let thread = '';

  it('the field shape: two people talking, agentPosts [], told as CARE until the master settles it with why', async () => {
    thread = await chat.say(chat.bob, 'File hợp đồng gửi qua đâu vậy anh, mail hay drive?');
    await recorded(thread);
    const reply = await chat.say(
      chat.carol,
      'Em gửi vào drive chung nhé, mệt ghê cái mail',
      thread,
    );
    await recorded(reply);
    incident = await complaint(reply);
    expect(incident.agentPosts).toEqual([]);
    const care = `CARE IN THREAD ${thread} OF ROOM ${chat.rid}`;
    // red before: nothing let the master say it was not about the agent, so every pass carried it
    expect(await line()).toContain(care);
    expect(await line()).toContain(`room-incidents/${incident.id}/settle`);

    const bare = await settle(incident.id, {});
    expect(bare.status).toBe(400);
    const ok = await settle(incident.id, { reason: REASON });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({
      state: 'settled',
      careful: false,
      settled: { reason: REASON },
    });
    expect(await line()).not.toContain(care);
    // the owners still read it, with the master's reason
    expect((await incidents()).find((i) => i.id === incident.id)?.settled?.reason).toBe(REASON);
  });

  it('refuses a second settle and a word on a settled incident by name', async () => {
    expect(refusalCodes((await settle(incident.id, { reason: REASON })).body)).toEqual([
      'ROOM_INCIDENT_SETTLED',
    ]);
    const word = await api(agent, 'POST', `${base()}/${incident.id}/word`, {
      word: 'ok',
      message: thread,
    });
    expect(refusalCodes(word.body)).toEqual(['ROOM_INCIDENT_SETTLED']);
  });

  it('an owner’s stop said there later makes it stand again, the settle kept, and a stopped one is never settled', async () => {
    const stop = await chat.say(chat.alice, 'dừng', thread);
    await recorded(stop);
    const held = await api(agent, 'POST', `${base()}/${incident.id}/stop`, {
      message: stop,
      word: 'dừng',
    });
    expect(held.status, JSON.stringify(held.body)).toBe(201);
    expect(held.body).toMatchObject({
      state: 'standing',
      pauses: true,
      settled: { reason: REASON },
    });
    expect(await line()).toContain(`STOP POSTING IN THREAD ${thread} OF ROOM ${chat.rid}`);
    expect(refusalCodes((await settle(incident.id, { reason: REASON })).body)).toEqual([
      'ROOM_INCIDENT_STOPPED',
    ]);
  });
});

describe('an incident of a room its binding no longer names leaves the brief by itself (c137, FB-1706)', () => {
  it('is told while the binding names the room, and not once the binding drops it', async () => {
    const said = await chat.say(chat.bob, 'Trả lời kiểu này chán thật');
    await recorded(said);
    await complaint(said);
    const care = `CARE IN THREAD ${said} OF ROOM ${chat.rid}`;
    expect(await line()).toContain(care);
    const [binding] = await rows<{ id: string; config: unknown }>(
      sql`SELECT id, config FROM integration_bindings WHERE project_id = ${w.projectId}::uuid AND config ? 'masterVoice'`,
    );
    try {
      await rows(
        sql`UPDATE integration_bindings SET config = jsonb_set(config, '{rids}', '["another-room"]'::jsonb) WHERE id = ${binding?.id}::uuid`,
      );
      // red before: the brief carried it though a post there is refused SUPPORT_ROOM_SWITCHED_OFF
      expect(await line()).not.toContain(care);
    } finally {
      await rows(
        sql`UPDATE integration_bindings SET config = ${JSON.stringify(binding?.config)}::jsonb WHERE id = ${binding?.id}::uuid`,
      );
    }
    expect(await line()).toContain(care);
  });
});

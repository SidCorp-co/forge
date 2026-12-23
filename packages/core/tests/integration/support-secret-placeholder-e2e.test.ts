/**
 * A placeholder and a secret's name are no credential (ISS-2015). `Bearer <TOKEN>`, posted in
 * Forge-Communicate on 2026-12-23, was vaulted as `h-authorization-token-…`, and the room's agent
 * told the owner his message contained a token. Held here: such a message is recorded as written,
 * with no vault entry, no flag and no note; a real token beside a placeholder is still kept, and the
 * note shows it by its mask alone.
 *
 * @direct-test-of packages/core/src/support/secret-material.ts
 * @direct-test-of packages/core/src/support/secret-screen.ts
 * @direct-test-of packages/core/src/support/secret-keep.ts
 * @direct-test-of packages/core/src/support/secret-flag.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { ChannelWorld } from '../helpers/support-channel.js';
import type { Member } from '../helpers/support-world.js';

const w = new ChannelWorld();
const frank: Member = { userId: 'u-frank', username: 'frank' };
// an obvious fake in a token's shape, built here so no literal token sits in the tree
const TOKEN = ['fake', 'stg', 'Rt6yU8iO2pA4sD7fG9hJ'].join('-');

beforeAll(() => w.open(), 120_000);
afterAll(() => w.stop());

async function recorded(id: string): Promise<string | undefined> {
  const [row] = await rows<{ t: string }>(sql`
    SELECT input->>'text' AS t FROM support_actions
     WHERE room_id = ${w.roomId}::uuid AND external_id = ${id} AND kind = 'message_in'`);
  return row?.t;
}

async function say(text: string): Promise<string> {
  const id = await w.chat.say(frank, text);
  await expect.poll(() => recorded(id), { timeout: 15_000 }).toBeDefined();
  await w.settleWarm();
  return id;
}

async function flagged(id: string): Promise<number> {
  const [row] = await rows<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM support_actions
     WHERE room_id = ${w.roomId}::uuid AND kind = 'secret_flagged' AND input->>'message' = ${id}`);
  return Number(row?.n);
}

const notesIn = (thread: string): string[] =>
  w.box.turns
    .flatMap((t) => t.messages)
    .filter((m) => m.from === 'forge' && m.thread === thread)
    .map((m) => m.text);

async function vault(): Promise<{ message: string; name: string; ref: string }[]> {
  const list = await api(w.owner, 'GET', `/api/projects/${w.projectId}/kept-secrets`);
  expect(list.status, JSON.stringify(list.body)).toBe(200);
  return list.body.kept as { message: string; name: string; ref: string }[];
}

describe('ISS-2015: what names a credential is recorded as written', () => {
  it.each([
    "-H 'Authorization: Bearer <TOKEN>'",
    'sidcorp trỏ vào `secret://testing/prod-sidcorp-viewer`, chạy một lần', // i18n-allow: the Vietnamese message that was vaulted
  ])('vaults, flags and tells nothing of %s', async (text) => {
    w.box.model = async () => undefined;
    const id = await say(text);
    expect(await recorded(id)).toBe(text);
    expect(await flagged(id)).toBe(0);
    expect(notesIn(id)).toEqual([]);
    expect((await vault()).filter((e) => e.message === id)).toEqual([]);
  });

  it('still keeps a real token beside a placeholder, and its note shows the mask alone', async () => {
    w.box.model = async () => undefined;
    const id = await say(`-H 'Authorization: Bearer <TOKEN>'\nstaging token: ${TOKEN}`);
    const entry = (await vault()).find((e) => e.message === id);
    expect(await recorded(id)).toBe(
      `-H 'Authorization: Bearer <TOKEN>'\nstaging token: [Secret kept: ${entry?.name}]`,
    );
    await expect.poll(() => notesIn(id).length, { timeout: 15_000 }).toBe(1);
    const [note] = notesIn(id);
    expect(note).toContain(
      `${entry?.ref}, captured as ••••••••••••… (${TOKEN.length} characters, one run of letters, digits and marks)`,
    );
    expect(note).not.toContain(TOKEN);
  });
});

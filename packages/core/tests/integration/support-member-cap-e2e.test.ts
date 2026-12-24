// @direct-test-of packages/core/src/support/member-cap.ts
// @direct-test-of packages/core/src/support/inbound.ts
// @direct-test-of packages/core/src/support/store.ts
// @direct-test-of packages/core/src/support/last-resort.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// ISS-1601 (owner ruling 2026-12-05): a person's cap in one room is 30 messages in a MINUTE, counted
// by the time each message was written, never by the time core took it in. A room's backfilled
// history is taken in at once, so counting it by ingest time tripped the cap on a bound room's first
// live message, and the line that told it named nobody. Owners, admins and a project's deciders are
// never counted. The world is support-room-e2e's: the real Rocket.Chat connection manager against a
// chat server and a box playing the session's Claude Code.

const w = new SupportWorld();
/** The stand-in chat server, which can stamp a message with the time it was written. */
const chat = () => w.chat as StandInRocketChat;
const CAP = 30;
const MINUTE = 60_000;

beforeAll(async () => {
  await w.start();
  await w.bind();
}, 120_000);

afterAll(() => w.stop());

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// the cap's line, whatever span it names: it is the one core line that says the person wrote a lot
const limitLine = (l: { text: string }) => l.text.includes('khá nhiều tin nhắn'); // i18n-allow: the Vietnamese words of the cap's line (ISS-1601)
const limitLines = async (thread: string) =>
  (await w.chat.botLines()).filter((l) => l.tmid === thread && limitLine(l));
/** Core took the message in: its `message_in` is recorded on the room, whichever way the cap went. */
const taken = (id: string) =>
  expect
    .poll(
      async () =>
        (
          await rows<{ n: number }>(
            sql`SELECT count(*)::int AS n FROM support_actions WHERE project_id = ${w.projectId}::uuid AND kind = 'message_in' AND external_id = ${id}`,
          )
        )[0]?.n,
      { timeout: 60_000, interval: 100 },
    )
    .toBe(1);
const settle = () => new Promise((r) => setTimeout(r, 1500));

describe('ISS-1601: the per-person cap is thirty messages in a minute', () => {
  it('does not trip on the first live message of a room bound with a long history from one author', async () => {
    await w.untilWarm();
    const hourAgo = Date.now() - 60 * MINUTE;
    const first = await chat().sayAt(hourAgo, w.chat.bob, 'history 0');
    for (let i = 1; i <= CAP + 5; i++) {
      await chat().sayAt(hourAgo + i * 1000, w.chat.bob, `history ${i}`, first);
    }
    const live = await chat().sayAt(Date.now(), w.chat.bob, 'first live message', first);
    await taken(live);
    await settle();
    expect(await limitLines(first)).toHaveLength(0);
  });

  it('trips on the thirty-first message inside one minute: core posts no line, the message stays owed marked over the cap (ISS-2112)', async () => {
    const first = await w.chat.say(w.chat.alice, 'burst 0');
    let last = first;
    for (let i = 1; i <= CAP; i++) last = await w.chat.say(w.chat.alice, `burst ${i}`, first);
    await taken(last);
    await settle();
    expect(await limitLines(first)).toHaveLength(0);
    const [marked] = await rows<{ n: number; delivered: number }>(
      sql`SELECT count(*)::int AS n, count(*) FILTER (WHERE input->>'context' IS NULL)::int AS delivered FROM support_actions WHERE project_id = ${w.projectId}::uuid AND kind = 'message_in' AND external_id = ${last} AND (input->>'capped')::int = ${CAP}`,
    );
    expect(marked).toEqual({ n: 1, delivered: 1 });
  });

  it('does not trip on thirty-one messages spread over two minutes', async () => {
    const now = Date.now();
    const first = await chat().sayAt(now - 2 * MINUTE, w.chat.bob, 'spread 0');
    // one every four seconds: sixteen of the thirty-one fall in the last minute
    let last = first;
    for (let i = 1; i <= CAP; i++) {
      last = await chat().sayAt(now - 2 * MINUTE + i * 4000, w.chat.bob, `spread ${i}`, first);
    }
    await taken(last);
    await settle();
    expect(await limitLines(first)).toHaveLength(0);
  });

  it("never counts a project's decider", async () => {
    // alice is past the cap from the test above, inside the same minute
    const ruled = await api(w.owner, 'PUT', `/api/projects/${w.projectId}/knowledge/cap-decider`, {
      title: 'Alice decides filings',
      body: 'Owner ruling 2026-12-05: in the support room, a filing goes ahead on alice’s word.',
      kind: 'rule',
      confidence: 'verified',
      source: 'owner ruling 2026-12-05, ISS-1601',
      scope: 'the support room of this project',
      recheckWhen: 'the owner rules again on who decides a filing',
      metadata: { deciders: [{ member: w.chat.alice.username, acts: ['filing'] }] },
    });
    expect(ruled.status, JSON.stringify(ruled.body)).toBe(200);
    const thread = await w.chat.say(w.chat.alice, 'decider speaking');
    await taken(thread);
    await settle();
    expect(await limitLines(thread)).toHaveLength(0);
  });

  it('never counts a project admin: thirty-two messages in a minute are all handed on', async () => {
    const namespace = new URL(w.chat.serverUrl).host;
    await db.execute(sql`
      INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
      VALUES ('rocketchat', ${namespace}, ${w.chat.bob.userId}, ${w.chat.bob.username}, ${w.ownerId}, 'channel_email_match')`);
    const first = await w.chat.say(w.chat.bob, 'admin 0');
    let last = first;
    for (let i = 1; i <= CAP + 1; i++) last = await w.chat.say(w.chat.bob, `admin ${i}`, first);
    await taken(last);
    await settle();
    expect(await limitLines(first)).toHaveLength(0);
    const [held] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE project_id = ${w.projectId}::uuid AND kind = 'refused' AND tool = 'limit'`,
    );
    expect(held?.n).toBe(0);
  });
});

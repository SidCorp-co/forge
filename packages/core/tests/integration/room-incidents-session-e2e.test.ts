import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';

// @direct-test-of packages/core/src/support/room-incident-note.ts
// @direct-test-of packages/core/src/support/room-incident-watch.ts
// @direct-test-of packages/core/src/support/room-incident-record.ts
// @direct-test-of packages/core/src/support/room-incident-tell.ts
// @direct-test-of packages/core/src/support/prompt.ts

const w = new AgentWorld();
let incident = '';

const list = async () =>
  (await api(w.owner, 'GET', `/api/projects/${w.projectId}/support/room-incidents`)).body
    .incidents as { id: string; signal: string; postsAnyway: { text: string }[] }[];

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
}, 120_000);

afterAll(() => w.stop());

describe('a session room after a complaint', () => {
  it('keeps the post an agent made after recording a complaint, and refuses it no post', async () => {
    let replied: Record<string, unknown> = {};
    const { id, turn } = await w.hear(
      () => w.stand.say(w.stand.alice, '@babo Thằng này rất mệt nhé'),
      async (_t, act, message) => {
        // the session reads the message and judges it a complaint: core records what it cites
        const made = await api(
          w.owner,
          'POST',
          `/api/projects/${w.projectId}/support/room-incidents`,
          {
            rid: w.stand.rid,
            signal: 'complaint',
            messages: [message().message],
          },
        );
        expect(made.status, JSON.stringify(made.body)).toBe(201);
        replied = await act({
          action: 'reply',
          thread: message().thread,
          text: 'I am sorry about that.',
        });
      },
    );
    const [found] = await list();
    expect(found?.signal).toBe('complaint');
    incident = String(found?.id);
    expect(turn.text).toContain('Thằng này rất mệt nhé');
    expect(replied.isError, JSON.stringify(replied)).toBe(false);
    expect(JSON.stringify(replied.posting)).toContain(incident);
    expect(w.threadLines(w.stand.rid, id).map((l) => l.text)).toEqual(['I am sorry about that.']);
    expect((await list())[0]?.postsAnyway.map((p) => p.text)).toEqual(['I am sorry about that.']);
  });

  it('gives the owner’s chat the incident with its quote and the thread link', async () => {
    const notice = async () =>
      (
        await rows<{ note: string }>(sql`
          SELECT input->>'note' AS note FROM support_actions
           WHERE kind = 'message_in' AND actor_kind = 'core'
             AND input->'ownerNotice'->>'kind' = 'room-incident' ORDER BY created_at`)
      ).map((r) => r.note);
    await expect.poll(async () => (await notice()).length, { timeout: 30_000 }).toBe(2);
    const [told, flagged] = await notice();
    expect(told).toContain('Thằng này rất mệt nhé');
    expect(told).toContain(`Thread: ${w.stand.serverUrl}`);
    expect(told).toContain(`room-incidents/${incident}/word`);
    expect(flagged).toContain('I am sorry about that.');
  });

  it('keeps the pause on each turn until the owner’s word, then carries the word', async () => {
    const quiet = await w.hear(
      () => w.stand.say(w.stand.bob, '@babo how do I print a label?'),
      async (_t, act, message) => {
        const m = message();
        await act({ action: 'silent', thread: m.thread, message: m.message, reason: 'paused' });
      },
    );
    expect(quiet.turn.text).toContain("until the project's owner says you may");
    const word = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/support/room-incidents/${incident}/word`,
      { word: 'Answer them again, short.' },
    );
    expect(word.status, JSON.stringify(word.body)).toBe(200);
    const next = await w.hear(
      () => w.stand.say(w.stand.bob, '@babo and an envelope?'),
      async (_t, act, message) => {
        await act({ action: 'reply', thread: message().thread, text: 'From the order page.' });
      },
    );
    expect(next.turn.text).not.toContain("until the project's owner says you may");
    expect(next.turn.text).toContain('Answer them again, short.');
  });
});

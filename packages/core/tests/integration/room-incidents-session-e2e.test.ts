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
let thread = '';

const list = async () =>
  (await api(w.owner, 'GET', `/api/projects/${w.projectId}/support/room-incidents`)).body
    .incidents as { id: string; signal: string; postsAnyway: { text: string }[] }[];

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
}, 120_000);

afterAll(() => w.stop());

describe('a session room after a complaint', () => {
  it('is in careful mode after a complaint: the agent’s post is refused nothing and kept on no incident (ISS-2138)', async () => {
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
    thread = id;
    expect(turn.text).toContain('Thằng này rất mệt nhé');
    expect(replied.isError, JSON.stringify(replied)).toBe(false);
    expect(JSON.stringify(replied.posting ?? [])).not.toContain(incident);
    expect(w.threadLines(w.stand.rid, id).map((l) => l.text)).toEqual(['I am sorry about that.']);
    expect((await list())[0]?.postsAnyway).toEqual([]);
  });

  it('gives the owner’s chat the incident with its quote and the thread link', async () => {
    const notice = async () =>
      (
        await rows<{ note: string }>(sql`
          SELECT input->>'note' AS note FROM support_actions
           WHERE kind = 'message_in' AND actor_kind = 'core'
             AND input->'ownerNotice'->>'kind' = 'room-incident' ORDER BY created_at`)
      ).map((r) => r.note);
    await expect.poll(async () => (await notice()).length, { timeout: 30_000 }).toBe(1);
    const [told] = await notice();
    expect(told).toContain('Thằng này rất mệt nhé');
    expect(told).toContain(`Thread: ${w.stand.serverUrl}`);
    expect(told).toContain(`room-incidents/${incident}/word`);
  });

  it('puts careful mode in the complaint’s thread only, stops on an explicit stop there, and carries the word', async () => {
    const reply = async (
      _t: unknown,
      act: (a: Record<string, unknown>) => Promise<unknown>,
      message: () => { thread: string },
    ) => {
      await act({ action: 'reply', thread: message().thread, text: 'Noted.' });
    };
    const other = await w.hear(
      () => w.stand.say(w.stand.bob, '@babo how do I print a label?'),
      reply,
    );
    expect(other.turn.text).not.toContain('careful mode');
    expect(other.turn.text).not.toContain(incident);

    const here = await w.hear(
      () => w.stand.say(w.stand.bob, '@babo and an envelope?', thread),
      reply,
    );
    expect(here.turn.text).toContain('careful mode');
    expect(here.turn.text).toContain('Thằng này rất mệt nhé');
    expect(here.turn.text).toContain('Decisions that stand in this thread');

    const stopped = await w.hear(
      () => w.stand.say(w.stand.alice, '@babo dừng', thread),
      async (_t, act, message) => {
        const m = message();
        const out = await api(
          w.owner,
          'POST',
          `/api/projects/${w.projectId}/support/room-incidents/${incident}/stop`,
          { message: m.message, word: 'dừng' },
        );
        expect(out.status, JSON.stringify(out.body)).toBe(201);
        await act({ action: 'silent', thread: m.thread, message: m.message, reason: 'stopped' });
      },
    );
    expect(stopped.turn.text).toContain('careful mode');
    const held = await w.hear(
      () => w.stand.say(w.stand.bob, '@babo and a stamp?', thread),
      async (_t, act, message) => {
        const m = message();
        await act({ action: 'silent', thread: m.thread, message: m.message, reason: 'stopped' });
      },
    );
    expect(held.turn.text).toContain('You are stopped in this thread');
    const free = await w.hear(() => w.stand.say(w.stand.bob, '@babo and tape?'), reply);
    expect(free.turn.text).not.toContain('You are stopped');

    const word = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/support/room-incidents/${incident}/word`,
      { word: 'Answer them again, short.' },
    );
    expect(word.status, JSON.stringify(word.body)).toBe(200);
    const next = await w.hear(
      () => w.stand.say(w.stand.bob, '@babo and an envelope?', thread),
      reply,
    );
    expect(next.turn.text).not.toContain('You are stopped');
    expect(next.turn.text).toContain('Answer them again, short.');
  });
});

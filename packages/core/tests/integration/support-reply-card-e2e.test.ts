import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { AgentWorld } from '../helpers/support-agent-world.js';

// @direct-test-of packages/core/src/support/reply-attachments.ts
// @direct-test-of packages/core/src/support/reply-card-screen.ts
// @direct-test-of packages/core/src/support/service.ts
// @direct-test-of packages/core/src/integrations/rocketchat/rest-client.ts
// @direct-test-of packages/contracts/src/support.ts
//
// ISS-1562 (owner 2026-12-04): a room agent could post only text, so a status, an item or a choice had
// no card, colour, fields or buttons. A turn asked for an item's status now posts its card; a choice
// draws buttons whose press posts the numbered line, and the text still lists the options.

const w = new AgentWorld();

beforeAll(async () => {
  await w.openAgent();
}, 120_000);

afterAll(() => w.stop());

async function answer(args: Record<string, unknown>) {
  let out: Record<string, unknown> = {};
  const heard = await w.hear(
    () => w.stand.say(w.stand.bob, 'where does the export fix stand?'),
    async (_t, act, message) => {
      out = await act({ action: 'reply', thread: message().thread, ...args });
    },
  );
  return { out, thread: heard.id };
}

describe('a turn asked for an item’s status posts its card', () => {
  it('draws a card with the title linked, the state and owner as fields, the colour by state', async () => {
    const { out, thread } = await answer({
      text: 'The export fix is shipped.',
      card: {
        kind: 'issue',
        title: 'Export keeps the size column',
        state: 'Shipped',
        owner: 'Dana',
        link: 'https://forge.example.test/items/export-size',
        fields: [{ title: 'Version', value: '1.4.2' }],
      },
    });
    expect(out.isError, JSON.stringify(out)).toBe(false);
    const [line] = w.threadLines(w.stand.rid, thread);
    expect(line?.text).toBe('The export fix is shipped.');
    expect(line?.attachments).toEqual([
      expect.objectContaining({
        color: '#2e9d57',
        title: 'Export keeps the size column',
        title_link: 'https://forge.example.test/items/export-size',
        fields: [
          { title: 'State', value: 'Shipped', short: true },
          { title: 'Owner', value: 'Dana', short: true },
          { title: 'Version', value: '1.4.2', short: true },
        ],
      }),
    ]);
  });

  it('colours a waiting state amber, a blocked one red, and takes the tone where the state is not English', async () => {
    const waiting = await answer({
      text: 'It waits on a review.',
      card: { kind: 'release', title: 'Release 1.5', state: 'In review' },
    });
    expect(w.threadLines(w.stand.rid, waiting.thread)[0]?.attachments[0]?.color).toBe('#d9a21b');
    const blocked = await answer({
      text: 'It is blocked.',
      card: { kind: 'requirement', title: 'Bulk edit', state: 'Blocked' },
    });
    expect(w.threadLines(w.stand.rid, blocked.thread)[0]?.attachments[0]?.color).toBe('#d64545');
    const other = await answer({
      text: 'Đã xong.', // i18n-allow: a state said in the room's own language
      card: { kind: 'issue', title: 'Xuất file', state: 'Đã phát hành', tone: 'done' }, // i18n-allow: same
    });
    expect(w.threadLines(w.stand.rid, other.thread)[0]?.attachments[0]?.color).toBe('#2e9d57');
  });

  it('refuses a card whose link is no web address, posting nothing', async () => {
    const { out, thread } = await answer({
      text: 'See it.',
      card: { kind: 'issue', title: 'Export', state: 'Open', link: 'javascript:alert(1)' },
    });
    expect(out.isError).toBe(true);
    expect(w.threadLines(w.stand.rid, thread)).toEqual([]);
  });
});

describe('a choice draws buttons and keeps the numbered options in the text', () => {
  const text = 'Which export do you want?\n1. CSV (recommended)\n2. Excel';

  it('posts one button per option, each pressing as its numbered line', async () => {
    const { out, thread } = await answer({ text, choices: ['CSV', 'Excel'] });
    expect(out.isError, JSON.stringify(out)).toBe(false);
    expect(JSON.stringify(out.posting ?? [])).not.toMatch(/incident \w|owed item/);
    const [line] = w.threadLines(w.stand.rid, thread);
    expect(line?.text).toBe(text);
    expect(line?.attachments[0]?.actions).toEqual([
      expect.objectContaining({ text: 'CSV', msg: '1. CSV', msg_in_chat_window: true }),
      expect.objectContaining({ text: 'Excel', msg: '2. Excel', msg_in_chat_window: true }),
    ]);
  });

  it('says back, as a fact, that the text does not list an option, and the post stands', async () => {
    const { out, thread } = await answer({ text: 'CSV or Excel?', choices: ['CSV', 'Excel'] });
    expect(out.isError).toBe(false);
    expect((out.posting as string[]).join(' ')).toContain(
      'does not list "CSV", "Excel" as numbered lines',
    );
    expect(w.threadLines(w.stand.rid, thread)).toHaveLength(1);
  });

  it('refuses one option, which is no choice', async () => {
    const { out } = await answer({ text: '1. CSV', choices: ['CSV'] });
    expect(out.isError).toBe(true);
  });
});

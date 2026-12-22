import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

/**
 * The box a render opens, standing in for a browser on a device this world lacks: a real box row core
 * acts on, whose device is a socket in this process. What its page holds is what the render script
 * was sent, so the frame the stream hands differs from the blank page once a drawing is on it.
 */
const fake = vi.hoisted(() => ({
  deviceId: '',
  opened: [] as { url: string }[],
  closed: 0,
  /** What each box's page was told to draw: the render script's `m` data. */
  drawn: new Map<string, { form: string; spec: string }>(),
  /** The stream hands the blank page's frame however long it is asked. */
  stale: false,
  /** What the render's state read answers. */
  state: 'done',
}));

vi.mock('../../src/boxes/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/boxes/index.js')>();
  const { db } = await import('../../src/db/client.js');
  const { boxes } = await import('../../src/db/schema-boxes.js');
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  return {
    ...real,
    openBox: async (actor: { userId: string }, projectId: string, req: { url: string }) => {
      fake.opened.push({ url: req.url });
      const [row] = await db
        .insert(boxes)
        .values({
          deviceId: fake.deviceId,
          projectId,
          mode: 'browser',
          state: 'agent',
          url: req.url,
          createdBy: actor.userId,
          openedAt: new Date(),
          readyAt: new Date(),
        })
        .returning({ id: boxes.id });
      return { id: row?.id as string };
    },
    boxById: async (id: string) => {
      const [row] = await db.select().from(boxes).where(sql`${boxes.id} = ${id}::uuid`);
      return row
        ? { id, projectId: row.projectId, createdBy: row.createdBy, state: 'agent' }
        : null;
    },
    closeBox: async () => {
      fake.closed += 1;
      return {};
    },
    boxShot: async (boxId: string) => {
      const page = fake.drawn.get(boxId);
      const bytes = page && !fake.stale ? Buffer.concat([PNG, Buffer.from(page.spec)]) : PNG;
      return { ok: true, bytes, mime: 'image/png' };
    },
  };
});

import { completeAct } from '../../src/boxes/acts.js';
import type { BoxRow } from '../../src/db/schema-boxes.js';
import { deviceRoom, roomManager } from '../../src/lib/rooms.js';
import { createTestDevice, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/render-act.ts
// @direct-test-of packages/core/src/support/render-script.ts
// @direct-test-of packages/core/src/support/render-routes.ts
// @direct-test-of packages/core/src/support/reply-shots.ts

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

type Acts = (args: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** A member asks `ask`; the session runs `turn` on its thread. Answers what `turn` returned. */
async function inTurn<T>(ask: string, turn: (act: Acts, thread: string) => Promise<T>): Promise<T> {
  await w.settleWarm();
  let out: { value: T } | null = null;
  w.box.model = async (t, act) => {
    const m = t.messages.find((x) => x.from !== 'forge' && x.text === ask);
    if (!m) return;
    out = { value: await turn(act, m.thread) };
  };
  await chat.say(chat.bob, ask);
  await expect.poll(() => out, { timeout: 30_000 }).not.toBeNull();
  await w.settleWarm();
  w.box.model = async () => {};
  return (out as unknown as { value: T }).value;
}

const failed = async (act: Acts, args: Record<string, unknown>) => JSON.stringify(await act(args));

/** What the box's browser does with one act core sent it, and what it prints. */
function runOnBox(boxId: string, command: string[]): string {
  const [verb, a = ''] = command;
  if (verb !== 'eval') return '';
  if (a.includes('=> String(window[')) return JSON.stringify(fake.state);
  const m = /const m = (\{.*\});/.exec(a);
  if (m) fake.drawn.set(boxId, JSON.parse(m[1] as string) as { form: string; spec: string });
  return 'started';
}

const device = {
  readyState: 1,
  send(payload: string) {
    const { event, data } = JSON.parse(payload) as {
      event: string;
      data: { boxId: string; actId: string; command: string[] };
    };
    if (event !== 'box.act') return;
    setImmediate(async () => {
      await completeAct({ id: data.boxId } as BoxRow, {
        actId: data.actId,
        exitCode: 0,
        stdout: runOnBox(data.boxId, data.command),
        stderr: '',
        durationMs: 3,
      });
    });
  },
};

beforeAll(async () => {
  await w.start();
  await rows(
    sql`UPDATE project_policies SET document = jsonb_set(document, '{tiers}', '{"declared":{"box:browser":"development"}}'::jsonb) WHERE project_id = ${w.projectId}`,
  );
  await w.bind();
  chat = w.chat as StandInRocketChat;
  fake.deviceId = await createTestDevice(w.ownerId);
  roomManager.subscribe(device as never, deviceRoom(fake.deviceId));
}, 120_000);

afterAll(async () => {
  roomManager.removeAll(device as never);
  await w.stop();
});

const FLOW =
  'flowchart TD\n  A[Order placed] --> B[Paid] --> C[Packed] --> D[Shipped] --> E[Delivered]';

// ISS-1526 (owner 2026-12-03): a process past 3 steps is a picture in the thread, never text and
// never a path on the box. The diagram is drawn by the standard renderer in a box's browser, kept as
// the room's picture, and the reply names it in `shots`.
describe('a room agent shows a process as a rendered picture in the thread (ISS-1526)', () => {
  it('draws a five-step diagram, posts it as an image attachment with a short line, and closes the box', async () => {
    fake.state = 'done';
    const closedBefore = fake.closed;
    const text = 'Here is how an order moves.';
    const { drawn, replied, thread } = await inTurn(
      'How does an order move from payment to shipment?',
      async (act, thread) => {
        const drawn = await act({ action: 'render', thread, form: 'diagram', spec: FLOW });
        const replied = await act({
          action: 'reply',
          thread,
          text,
          shots: [(drawn as { picture?: unknown }).picture],
        });
        return { drawn, replied, thread };
      },
    );
    expect(drawn, JSON.stringify(drawn)).toMatchObject({
      form: 'diagram',
      picture: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    // the picture is an upload id and the answer holds no path on the box
    expect(JSON.stringify(drawn)).not.toMatch(/\/tmp|\/home|\.png/);
    expect(replied, JSON.stringify(replied)).toMatchObject({ messageId: expect.any(String) });
    const lines = await w.untilLines((ls) => ls.some((l) => l.tmid === thread && l.file));
    const posted = lines.find((l) => l.tmid === thread && l.file);
    expect(posted?.file?.mime).toBe('image/png');
    expect(lines.filter((l) => l.tmid === thread).map((l) => l.text)).not.toContain(
      expect.stringMatching(/\/tmp|\/home/),
    );
    // the renderer was handed the agent's spec as data, in a blank page it opened and closed itself
    expect([...fake.drawn.values()].some((d) => d.form === 'diagram' && d.spec === FLOW)).toBe(
      true,
    );
    expect(fake.opened.at(-1)?.url).toBe('about:blank');
    expect(fake.closed).toBe(closedBefore + 1);
  });

  it('refuses a spec no renderer can draw by name before any box is opened', async () => {
    const opened = fake.opened.length;
    const said = await inTurn('Draw me nothing', async (act, thread) => {
      const out = [
        await failed(act, { action: 'render', thread, form: 'chart', spec: 'not json' }),
        await failed(act, {
          action: 'render',
          thread,
          form: 'chart',
          spec: '{"type":"treemap","data":{"datasets":[{"data":[1]}]}}',
        }),
        await failed(act, { action: 'render', thread, form: 'drawing', spec: '<div>hi</div>' }),
        await failed(act, { action: 'render', thread, form: 'diagram', spec: '1 -> 2' }),
        await failed(act, { action: 'render', thread, form: 'poster', spec: 'x' }),
      ];
      await act({ action: 'silent', thread, reason: 'test' });
      return out;
    });
    for (const one of said.slice(0, 4)) expect(one).toContain('SUPPORT_RENDER_SPEC_BAD');
    expect(said[0]).toContain('Chart.js config as JSON');
    expect(said[1]).toContain("a chart's type is one of bar, line");
    expect(said[2]).toContain('opens with <svg');
    expect(said[3]).toContain('opens with its type');
    expect(said[4]).toContain('form');
    expect(fake.opened.length).toBe(opened);
  });

  it("says the renderer's own words when it cannot draw, keeps no picture, and still closes the box", async () => {
    fake.state = 'error: Parse error on line 2';
    const closedBefore = fake.closed;
    const rowsBefore = await rows(
      sql`SELECT 1 FROM support_actions WHERE project_id = ${w.projectId}::uuid AND tool = 'render'`,
    );
    try {
      const said = await inTurn('Draw a broken flow', async (act, thread) => {
        const out = await failed(act, {
          action: 'render',
          thread,
          form: 'diagram',
          spec: 'flowchart TD\n  A -->',
        });
        await act({ action: 'silent', thread, reason: 'test' });
        return out;
      });
      expect(said).toContain('SUPPORT_RENDER_SPEC_BAD');
      expect(said).toContain('Parse error on line 2');
    } finally {
      fake.state = 'done';
    }
    expect(fake.closed).toBe(closedBefore + 1);
    const after = await rows(
      sql`SELECT 1 FROM support_actions WHERE project_id = ${w.projectId}::uuid AND tool = 'render'`,
    );
    expect(after.length).toBe(rowsBefore.length);
  });

  it('refuses a picture the stream never updated, so a blank page is never posted as the drawing', async () => {
    fake.stale = true;
    try {
      const said = await inTurn('Draw a stale flow', async (act, thread) => {
        const out = await failed(act, { action: 'render', thread, form: 'diagram', spec: FLOW });
        await act({ action: 'silent', thread, reason: 'test' });
        return out;
      });
      expect(said).toContain('SUPPORT_RENDER_NOT_DRAWN');
      expect(said).toContain('sent no picture of the drawing');
    } finally {
      fake.stale = false;
    }
  });

  it('refuses a reply naming a picture no look or render of its thread took', async () => {
    const said = await inTurn('Post a stranger', async (act, thread) => {
      const out = await failed(act, {
        action: 'reply',
        thread,
        text: 'x',
        shots: ['00000000-0000-4000-8000-000000000000'],
      });
      await act({ action: 'silent', thread, reason: 'test' });
      return out;
    });
    expect(said).toContain('SUPPORT_REPLY_SHOT_UNKNOWN');
    expect(said).toContain('support.look or support.render');
  });
});

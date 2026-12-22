import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

/**
 * The box a look opens, standing in for a browser on a device this world lacks: a real box row core
 * acts on, whose device is a socket in this process, and whose page is `tests/helpers/mark-dom.ts`:
 * the real mark script runs against it, and what it showed each time a picture was taken is kept.
 */
const fake = vi.hoisted(() => ({
  deviceId: '',
  boxes: new Set<string>(),
  pages: new Map<
    string,
    { overlay(): string | null; blurred(): string[]; run(script: string): string }
  >(),
  shots: [] as { boxId: string; overlay: string | null; blurred: string[] }[],
  /** The stream hands only the frame it held before the mark (ISS-1526), however long it is asked. */
  stale: false,
}));

vi.mock('../../src/boxes/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/boxes/index.js')>();
  const { db } = await import('../../src/db/client.js');
  const { boxes } = await import('../../src/db/schema-boxes.js');
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  return {
    ...real,
    openBox: async (actor: { userId: string }, projectId: string, req: { url: string }) => {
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
      const id = row?.id as string;
      fake.boxes.add(id);
      return { id };
    },
    boxById: async (id: string) => {
      const [row] = await db.select().from(boxes).where(sql`${boxes.id} = ${id}::uuid`);
      return row
        ? { id, projectId: row.projectId, createdBy: row.createdBy, state: 'agent' }
        : null;
    },
    closeBox: async () => ({}),
    boxShot: async (boxId: string) => {
      const page = fake.pages.get(boxId);
      const overlay = page?.overlay() ?? null;
      fake.shots.push({ boxId, overlay, blurred: page?.blurred() ?? [] });
      // a frame differs from another when the page it shows does: the overlay is in its bytes
      const bytes = fake.stale ? PNG : Buffer.concat([PNG, Buffer.from(overlay ?? '')]);
      return { ok: true, bytes, mime: 'image/png' };
    },
  };
});

import { completeAct } from '../../src/boxes/acts.js';
import type { BoxRow } from '../../src/db/schema-boxes.js';
import { deviceRoom, roomManager } from '../../src/lib/rooms.js';
import { createTestDevice, rows } from '../helpers/factories.js';
import { makePage } from '../helpers/mark-dom.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/look-act.ts
// @direct-test-of packages/core/src/support/look-mark.ts
// @direct-test-of packages/core/src/support/look-session.ts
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

/** What an act answered, refused or not, as text. */
const failed = async (act: Acts, args: Record<string, unknown>) => JSON.stringify(await act(args));

/** Everything core kept of this project's room: its actions, as text. */
const roomRows = async () =>
  JSON.stringify(
    await rows(
      sql`SELECT input, output FROM support_actions WHERE project_id = ${w.projectId}::uuid`,
    ),
  );

/** What the box's browser does with one act core sent it, and what it prints. */
function runOnBox(boxId: string, command: string[]): string {
  const [verb, a = ''] = command;
  if (verb === 'get') return 'https://stg.shop.example.test/settings/suppliers';
  if (verb === 'snapshot') return '- button "Create option set" [ref=e2]';
  if (verb === 'screenshot') return '/tmp/agent-browser/shot.png';
  if (verb === 'eval') {
    // the product's page, as the browser holds it: a button, a password field and another customer's email
    let page = fake.pages.get(boxId);
    if (!page) {
      page = makePage([
        { selector: '#create-option-set', rect: { left: 400, top: 220, width: 120, height: 32 } },
        {
          selector: 'input[type=password]',
          rect: { left: 10, top: 10, width: 100, height: 20 },
          secret: true,
        },
        { selector: '.customer-email', rect: { left: 10, top: 60, width: 160, height: 14 } },
      ]);
      fake.pages.set(boxId, page);
    }
    return page.run(a);
  }
  return '';
}

/** The box's device: a socket on its room that runs each `box.act` it is sent and reports it. */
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
  await seedProjectDocument(w.projectId, w.ownerId, {
    environments: {
      staging: {
        tier: 'staging',
        deploysFrom: 'main',
        deployment: { mode: 'external' },
        url: 'https://stg.shop.example.test',
      },
    },
    extra: { contentLanguage: 'en' },
  });
  await w.bind();
  chat = w.chat as StandInRocketChat;
  fake.deviceId = await createTestDevice(w.ownerId);
  roomManager.subscribe(device as never, deviceRoom(fake.deviceId));
}, 120_000);

afterAll(async () => {
  roomManager.removeAll(device as never);
  await w.stop();
});

// ISS-1522 (owner 2026-12-02, AdminHub-Support): the agent answered in prose from code, with no
// picture of the screen. A look can now mark the exact spot, and the marked picture is the one its
// reply posts, with what a picture may not show hidden at the moment it is taken.
describe('a look marks the spot in the picture its reply posts (ISS-1522)', () => {
  it('draws the mark and hides the password and the named customer data when the picture is taken, then takes both off', async () => {
    fake.shots.length = 0;
    const text = 'The Create button is gone:\n\n- the supplier’s flag is off';
    const { first, marked, replied, thread } = await inTurn(
      'Where is the Create button?',
      async (act, thread) => {
        const first = await act({
          action: 'look',
          thread,
          environment: 'staging',
          path: '/settings/suppliers',
        });
        const marked = await act({
          action: 'look',
          thread,
          box: first.box,
          mark: {
            selector: '#create-option-set',
            kind: 'box',
            label: 'Create',
            blur: ['.customer-email'],
          },
        });
        const replied = await act({ action: 'reply', thread, text, shots: [marked.picture] });
        return { first, marked, replied, thread };
      },
    );
    expect(marked, JSON.stringify(marked)).toMatchObject({
      marked: { kind: 'box', blurred: 2, shown: true },
      picture: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    // the unmarked first look's picture shows no overlay; the marked one shows it, and both hidden elements blurred
    const ofBox = fake.shots.filter((s) => s.boxId === first.box);
    const plain = ofBox[0] as (typeof fake.shots)[number];
    const withMark = ofBox[ofBox.length - 1] as (typeof fake.shots)[number];
    expect(plain.overlay).toBeNull();
    // the frame held before the overlay was drawn is read first, so the kept one is known to differ from it
    expect(ofBox[1]?.overlay).toBeNull();
    expect(withMark.overlay).toContain('Create');
    expect(withMark.overlay).toContain('left:397px;top:217px;width:126px;height:38px');
    expect(withMark.blurred.sort()).toEqual(['.customer-email', 'input[type=password]']);
    // and the page was left as it was
    expect(fake.pages.get(String(first.box))?.overlay()).toBeNull();
    expect(fake.pages.get(String(first.box))?.blurred()).toEqual([]);
    // the marked picture is the one posted in the thread
    expect(replied, JSON.stringify(replied)).toMatchObject({ messageId: expect.any(String) });
    const lines = await w.untilLines((ls) => ls.some((l) => l.tmid === thread && l.file));
    expect(lines.find((l) => l.tmid === thread && l.file)?.file?.mime).toBe('image/png');
    expect(await roomRows()).toContain('"blurred":2');
  });

  // ISS-1526: the stream hands its newest frame, which can predate the overlay; a frame that never
  // differs from the unmarked one is kept but said not shown, so the agent looks again
  it('says the mark is not shown where the stream never hands a frame that differs from the unmarked one', async () => {
    fake.stale = true;
    try {
      const out = await inTurn('Where is the stale button?', async (act, thread) => {
        const first = await act({ action: 'look', thread, environment: 'staging' });
        const marked = await act({
          action: 'look',
          thread,
          box: first.box,
          mark: { selector: '#create-option-set' },
        });
        await act({ action: 'silent', thread, reason: 'test' });
        return marked;
      });
      expect(out, JSON.stringify(out)).toMatchObject({ marked: { kind: 'box', shown: false } });
    } finally {
      fake.stale = false;
    }
  });

  it('refuses a mark on a spot the screen does not hold, names it, keeps no picture and leaves the page as it was', async () => {
    fake.shots.length = 0;
    const out = await inTurn('Where is the Delete button?', async (act, thread) => {
      const first = await act({ action: 'look', thread, environment: 'staging' });
      const shotsBefore = fake.shots.length;
      const said = await failed(act, {
        action: 'look',
        thread,
        box: first.box,
        mark: { selector: '#delete-everything' },
      });
      await act({ action: 'silent', thread, reason: 'test' });
      return { said, first, shotsBefore };
    });
    expect(out.said).toContain('SUPPORT_LOOK_MARK_MISSED');
    expect(out.said).toContain('no element matches #delete-everything');
    // only the frame read before the overlay was drawn (nothing is kept): no picture was taken after it
    expect(fake.shots.length).toBe(out.shotsBefore + 1);
    expect(out.said).not.toContain('"picture"');
    expect(fake.pages.get(String(out.first.box))?.blurred()).toEqual([]);
  });

  it('refuses a mark that names no spot and nothing to hide', async () => {
    const said = await inTurn('Mark nothing', async (act, thread) => {
      const first = await act({ action: 'look', thread, environment: 'staging' });
      const out = await failed(act, {
        action: 'look',
        thread,
        box: first.box,
        mark: { label: 'here' },
      });
      await act({ action: 'silent', thread, reason: 'test' });
      return out;
    });
    expect(said).toContain('SUPPORT_LOOK_MARK_MISSED');
    expect(said).toContain('a mark names its spot by `selector` or by `at`');
  });
});

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
  // the web app is served apart from core's own address: a reminder links the web app's pages
  process.env.CORS_ORIGINS = 'https://web.forge.test';
});
// a core that knows no web address: its waits would be handed with links that open nowhere
const web = vi.hoisted(() => ({ unset: false }));
vi.mock('../../src/lib/web-base-url.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/web-base-url.js')>();
  return { webBaseUrl: () => (web.unset ? undefined : real.webBaseUrl()) };
});
// a chat server that lists no members just then: `fetchRoomMembers` answers null as it does on any failure
const members = vi.hoisted(() => ({ down: false }));
vi.mock('../../src/integrations/rocketchat/rest-client.js', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../../src/integrations/rocketchat/rest-client.js')>();
  return {
    ...real,
    fetchRoomMembers: (...a: Parameters<typeof real.fetchRoomMembers>) =>
      members.down ? null : real.fetchRoomMembers(...a),
  };
});

import { db } from '../../src/db/client.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { fireWaitReminders, forgetSettledMornings } from '../../src/support/wait-reminder.js';
import { api } from '../helpers/api.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { AgentWorld, OWNER_ID } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import { inUntrustedFrame } from '../helpers/untrusted-frame.js';
import { HOUR, linkOf, reminderWorld } from '../helpers/wait-reminder-world.js';

// @direct-test-of packages/core/src/support/wait-reminder.ts
// @direct-test-of packages/core/src/support/wait-reminder-waits.ts
// @direct-test-of packages/core/src/support/wait-reminder-post.ts
// @direct-test-of packages/core/src/support/checks.ts
// @direct-test-of packages/core/src/support/acts.ts
// @direct-test-of packages/core/src/support/technical-channel.ts
// @direct-test-of packages/core/src/messaging/internal-codes.ts
// @direct-test-of packages/core/src/timer-registry.ts
//
// ISS-1343 (owner 2026-11-19): each morning every wait of a project open 12 hours or more is listed
// in one post in the project's own thread of the operations room its organization shares (never the
// owner's direct message by default, ISS-1623), written by that room's agent from what core hands it,
// every morning until the record settles it. A wait that can be written nowhere is refused by name
// on the bell of whoever it waits on.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const DM = 'D-alice';

const w = new AgentWorld();
let ops = '';
let opsBinding = '';
let slug = '';
let issueId = '';
/** 08:00 in Ho Chi Minh City (01:00 UTC) on the latest morning already past. */
let morning = new Date();

const rw = reminderWorld(w);
const { state, ask, answer, runMorning, projectThread } = rw;

beforeAll(async () => {
  await rw.open();
  ({ ops, opsBinding, slug, issueId, morning } = state);
}, 120_000);

afterAll(() => w.stop());

beforeEach(() => {
  w.box.model = async () => {};
});

describe('ISS-1343: the morning reminder of what waits on a person', () => {
  let evening = '';
  let night = '';
  const EVENING = 'Ship the size-M print rule before the catalog sync?';
  const NIGHT = 'Move the nightly import to 02:00?';

  it('lists a wait asked at 20:00 the next morning and not one asked at 03:00, nor two the record settled, in the project thread of the shared room', async () => {
    evening = await ask(EVENING, new Date(morning.getTime() - 12 * HOUR));
    night = await ask(NIGHT, new Date(morning.getTime() - 5 * HOUR));
    const answered = await ask(
      'Rotate the relay key this week?',
      new Date(morning.getTime() - 30 * HOUR),
    );
    const voided = await ask('Keep the old export?', new Date(morning.getTime() - 30 * HOUR));
    expect((await answer(answered)).status).toBe(200);
    const v = await api(w.owner, 'POST', `/api/questions/${voided}/void`, { reason: 'replaced' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);

    const { handed, outs } = await runMorning(morning, async (note) => ({
      finding: `@alice còn một việc chờ anh từ tối qua: [in size M trước khi sync](${linkOf(note.text, 1)}). Em đề xuất: ship luôn.`,
    }));
    expect(handed).toHaveLength(1);
    const note = handed[0]?.text ?? '';
    expect(note).toContain(EVENING);
    expect(note).toContain('waited 12 hours');
    // ISS-1425: the ask and the recommendation stand inside the untrusted frame
    expect(inUntrustedFrame(note, 'recommended: Ship it')).toBe(true);
    expect(note).toContain('owed by: @alice');
    expect(linkOf(note, 1)).toBe(`https://web.forge.test/projects/${slug}/issues/${issueId}`);
    for (const absent of [NIGHT, 'Rotate the relay key', 'Keep the old export']) {
      expect(note).not.toContain(absent);
    }
    expect(outs, JSON.stringify(outs)).toHaveLength(1);
    expect(code(outs[0]), JSON.stringify(outs[0])).toBeUndefined();
    // one post, in the project's own thread of the shared room, the link behind words: the screen admits it
    const thread = await projectThread();
    const posted = w.threadLines(ops, thread).filter((l) => l.text.includes('size M'));
    expect(posted).toHaveLength(1);
    expect(posted[0]?.text).toContain(`(${linkOf(note, 1)})`);
    expect(w.stand.linesIn(DM).some((l) => l.text.includes('size M'))).toBe(false);
    // once a morning: the same morning hands nothing again
    expect((await runMorning(morning, async () => null)).handed).toEqual([]);
  });

  it('lists the unanswered wait every morning, the 03:00 one the morning after, and drops each once answered', async () => {
    const next = new Date(morning.getTime() + 24 * HOUR);
    const second = await runMorning(next, async () => ({ finding: null }));
    const note = second.handed[0]?.text ?? '';
    expect(note.indexOf(EVENING)).toBeGreaterThan(-1);
    expect(note.indexOf(NIGHT)).toBeGreaterThan(note.indexOf(EVENING));
    expect(second.outs.map(code)).toEqual([undefined]);
    expect((await answer(evening)).status).toBe(200);
    const third = await runMorning(new Date(next.getTime() + 24 * HOUR), async () => ({
      finding: null,
    }));
    expect(third.handed[0]?.text).toContain(NIGHT);
    expect(third.handed[0]?.text).not.toContain(EVENING);
  });

  it('refuses a post naming a wait the record settled after it was handed, and takes the rest', async () => {
    const day = new Date(morning.getTime() + 72 * HOUR);
    const { outs } = await runMorning(day, async (note) => {
      expect((await answer(night)).status).toBe(200);
      return { finding: `@alice [giờ chạy import](${linkOf(note.text, 1)}) vẫn chờ anh.` };
    });
    expect(outs.map(code)).toEqual(['SUPPORT_REMINDER_SETTLED']);
    expect(JSON.stringify(outs[0])).toContain(NIGHT);
    const thread = await projectThread();
    expect(w.threadLines(ops, thread).some((l) => l.text.includes('giờ chạy import'))).toBe(false);
  });

  it('is turned off and its hour set in the project document', async () => {
    const pending = await ask(
      'Publish the spring catalog?',
      new Date(morning.getTime() - 36 * HOUR),
    );
    const set = (value: unknown) =>
      db.execute(sql`
        UPDATE project_config_documents
           SET document = jsonb_set(document, '{waitReminder}', ${JSON.stringify(value)}::jsonb), revision = revision + 1
         WHERE project_id = ${w.projectId}`);
    const day = new Date(morning.getTime() + 96 * HOUR);
    await set({ on: false });
    expect((await runMorning(day, async () => null)).handed).toEqual([]);
    await set({ hour: 9 });
    expect((await runMorning(day, async () => null)).handed).toEqual([]);
    const nine = await runMorning(new Date(day.getTime() + HOUR), async () => ({ finding: null }));
    expect(nine.handed[0]?.text).toContain('Publish the spring catalog?');
    await db.execute(
      sql`UPDATE project_config_documents SET document = document - 'waitReminder', revision = revision + 1 WHERE project_id = ${w.projectId}`,
    );
    expect((await answer(pending)).status).toBe(200);
  });

  it('refuses by name, on the bell of whoever it waits on, a project whose waits can be written nowhere', async () => {
    const alone = await createTestProject(w.ownerId);
    await addProjectMember(alone.id, w.ownerId, 'owner');
    const lone = await createTestIssue(alone.id, w.ownerId, 11, {
      status: 'in_progress',
      createdAt: new Date(morning.getTime() - 72 * HOUR),
    });
    const asked = await api(w.owner, 'POST', '/api/questions', {
      issueId: lone.id,
      prompt: 'Approve the new supplier?',
      options: [
        { id: 'yes', label: 'Yes', authority: 'writer', bindsTo: 'project', executedBy: 'agent' },
      ],
      recommendedOptionId: 'yes',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    await db.execute(
      sql`UPDATE agent_questions SET created_at = now() - interval '2 days', steps = (SELECT jsonb_agg(s - 'askedAt') FROM jsonb_array_elements(steps) s) WHERE id = ${String(asked.body.id)}::uuid`,
    );
    forgetSettledMornings();
    await fireWaitReminders(new Date(morning.getTime() + 144 * HOUR));
    const alerts = await rows<{ title: string; body: string }>(sql`
      SELECT n.title, n.body FROM notifications n
       WHERE n.project_id = ${alone.id}::uuid AND n.type = 'ops_alert'`);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.title).toContain('reminder not sent');
    // ISS-1623: no thread and no direct message named is no channel, never the owner's direct message
    expect(alerts[0]?.body).toContain('SUPPORT_TECHNICAL_CHANNEL_UNNAMED');
  });

  it('refuses by name, on the bell of whoever it waits on, a morning whose waits have no web page to link', async () => {
    const unlinked = await createTestProject(w.ownerId);
    await addProjectMember(unlinked.id, w.ownerId, 'owner');
    const loose = await createTestIssue(unlinked.id, w.ownerId, 12, {
      status: 'in_progress',
      createdAt: new Date(morning.getTime() - 72 * HOUR),
    });
    const asked = await api(w.owner, 'POST', '/api/questions', {
      issueId: loose.id,
      prompt: 'Approve the new supplier?',
      options: [
        { id: 'yes', label: 'Yes', authority: 'writer', bindsTo: 'project', executedBy: 'agent' },
      ],
      recommendedOptionId: 'yes',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    await db.execute(
      sql`UPDATE agent_questions SET created_at = now() - interval '2 days', steps = (SELECT jsonb_agg(s - 'askedAt') FROM jsonb_array_elements(steps) s) WHERE id = ${String(asked.body.id)}::uuid`,
    );
    forgetSettledMornings();
    web.unset = true;
    try {
      await fireWaitReminders(new Date(morning.getTime() + 144 * HOUR));
    } finally {
      web.unset = false;
    }
    const alerts = await rows<{ title: string; body: string }>(sql`
      SELECT n.title, n.body FROM notifications n
       WHERE n.project_id = ${unlinked.id}::uuid AND n.type = 'ops_alert'`);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.title).toContain('reminder not sent');
    expect(alerts[0]?.body).toContain('SUPPORT_REMINDER_NO_WEB');
  });
});

// ISS-1623 (owner 2026-12-06): the owner's direct message with the bot is never the channel
describe("ISS-1623: a morning reminder never picks the owner's direct message", () => {
  for (const [path, offset, refused] of [
    ['the organization binds no shared room', 120, 'SUPPORT_TECHNICAL_CHANNEL_UNNAMED'],
    ['the project names a direct message', 288, 'SUPPORT_TECHNICAL_CHANNEL_DM_REFUSED'],
  ] as const) {
    it(`refuses by name on the bell, never writing to the owner's direct message, where ${path}`, async () => {
      const banner = await ask(
        `Turn on the weekend sale banner? (${path})`,
        new Date(morning.getTime() - 20 * HOUR),
      );
      await db.execute(
        offset === 120
          ? sql`UPDATE integration_bindings SET active = false WHERE id = ${opsBinding}::uuid`
          : sql`UPDATE project_config_documents SET document = jsonb_set(document, '{technicalChannel}', '{"kind":"dm"}'::jsonb), revision = revision + 1 WHERE project_id = ${w.projectId}`,
      );
      const dmBefore = w.stand.linesIn(DM).length;
      // an earlier morning's alert still open would take this one in, so it is read as resolved
      await db.execute(
        sql`UPDATE notifications SET resolved_at = now() WHERE resolution_key = ${`wait-reminder-unreached:${w.projectId}`} AND resolved_at IS NULL`,
      );
      try {
        const day = new Date(morning.getTime() + offset * HOUR);
        const { handed } = await runMorning(day, async (note) => ({
          finding: `@alice [banner cuối tuần](${linkOf(note.text, 1)}) đang chờ anh.`,
        }));
        expect(handed).toEqual([]);
        expect(w.stand.linesIn(DM).length).toBe(dmBefore);
        const alerts = await rows<{ body: string }>(sql`
          SELECT body FROM notifications
           WHERE project_id = ${w.projectId}::uuid AND type = 'ops_alert' AND body LIKE ${`%${refused}%`}`);
        expect(alerts.length).toBeGreaterThan(0);
      } finally {
        await db.execute(
          sql`UPDATE integration_bindings SET active = true WHERE id = ${opsBinding}::uuid`,
        );
        await db.execute(
          sql`UPDATE project_config_documents SET document = document - 'technicalChannel', revision = revision + 1 WHERE project_id = ${w.projectId}`,
        );
        expect((await answer(banner)).status).toBe(200);
      }
    });
  }
});

// a reminder's result: given back where its post did not go out, and taken where it names an open wait
describe('ISS-1343: the morning result, taken once its post went out', () => {
  it('takes a post linking a page a still-open wait shares with one the record settled since', async () => {
    const gold = await ask(
      'Print the gift cards in gold?',
      new Date(morning.getTime() - 30 * HOUR),
    );
    const silver = await ask(
      'Print the gift cards in silver?',
      new Date(morning.getTime() - 30 * HOUR),
    );
    const day = new Date(morning.getTime() + 192 * HOUR);
    const { handed, outs } = await runMorning(day, async (note) => {
      expect((await answer(gold)).status).toBe(200);
      return { finding: `@alice [thẻ quà tặng màu bạc](${linkOf(note.text, 2)}) vẫn chờ anh.` };
    });
    // both are asked on one issue, so both link its page: the post names the open one
    expect(linkOf(handed[0]?.text ?? '', 1)).toBe(linkOf(handed[0]?.text ?? '', 2));
    expect(outs.map(code), JSON.stringify(outs)).toEqual([undefined]);
    const thread = await projectThread();
    expect(w.threadLines(ops, thread).some((l) => l.text.includes('thẻ quà tặng màu bạc'))).toBe(
      true,
    );
    expect((await answer(silver)).status).toBe(200);
  });

  it('takes the morning result only once its post went out: a refused channel or a failed post leaves it to answer again', async () => {
    const contract = await ask(
      'Renew the shipping contract?',
      new Date(morning.getTime() - 20 * HOUR),
    );
    const channel = (value: unknown) =>
      db.execute(
        value === null
          ? sql`UPDATE project_config_documents SET document = document - 'technicalChannel', revision = revision + 1 WHERE project_id = ${w.projectId}`
          : sql`UPDATE project_config_documents SET document = jsonb_set(document, '{technicalChannel}', ${JSON.stringify(value)}::jsonb), revision = revision + 1 WHERE project_id = ${w.projectId}`,
      );
    await db.execute(
      sql`UPDATE integration_bindings SET active = false WHERE id = ${opsBinding}::uuid`,
    );
    // a direct message to a person the chat server's directory does not hold: refused before any claim
    await channel({ kind: 'dm', user: 'u-nobody' });
    try {
      await w.settleWarm();
      const outs: Record<string, unknown>[] = [];
      let done = 0;
      w.box.model = async (turn, act) => {
        for (const m of turn.messages) {
          if (m.from !== 'forge' || !m.thread.startsWith('check:waits-')) continue;
          const finding = `@alice [hợp đồng vận chuyển](${linkOf(m.text, 1)}) đang chờ anh.`;
          const once = async () =>
            outs.push(await act({ action: 'check_result', check: m.thread, finding }));
          await once();
          // a direct message the project names, where its organization binds no shared room (ISS-1623)
          await channel({ kind: 'dm', user: OWNER_ID });
          w.stand.topLevelRefused = true;
          await once();
          w.stand.topLevelRefused = false;
          await once();
          await once();
          done += 1;
        }
      };
      forgetSettledMornings();
      const fired = await fireWaitReminders(new Date(morning.getTime() + 168 * HOUR));
      await expect.poll(() => done, { timeout: 20_000 }).toBe(fired);
      const codes = outs.map(code);
      expect(codes[0], JSON.stringify(outs[0])).toBe('SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE');
      // the chat server refused the line: the act fails, and the claim is given back
      expect(outs[1], JSON.stringify(outs[1])).toMatchObject({ isError: true });
      expect(JSON.stringify(outs[1])).toContain('chat.postMessage failed');
      expect(codes.slice(2), JSON.stringify(outs.slice(2))).toEqual([
        undefined,
        'SUPPORT_CHECK_ANSWERED',
      ]);
      const sent = w.stand.linesIn(DM).filter((l) => l.text.includes('hợp đồng vận chuyển'));
      expect(sent).toHaveLength(1);
    } finally {
      w.stand.topLevelRefused = false;
      await channel(null);
      await db.execute(
        sql`UPDATE integration_bindings SET active = true WHERE id = ${opsBinding}::uuid`,
      );
      expect((await answer(contract)).status).toBe(200);
    }
  });
});

// ISS-1498 (FB-885), ISS-1499: a wait owed by a person who is not a member of the thread's room is
// marked in the note, held on their own bell, and reached by the agent where they read, in a direct
// message it writes with `direct`; core never refuses the agent's thread post for an @-mention.
describe('ISS-1498, ISS-1499: a wait owed by someone outside the thread', () => {
  let decider = '';
  const outsiderBell = (userId: string) =>
    rows<{ title: string; body: string }>(sql`
      SELECT n.title, n.body FROM notifications n
        JOIN notification_delivery_members m ON m.notification_id = n.id
        JOIN notification_deliveries d ON d.id = m.delivery_id
       WHERE d.user_id = ${userId}::uuid AND n.project_id = ${w.projectId}::uuid AND n.type = 'ops_alert'`);

  beforeAll(async () => {
    const user = await createTestUser({ verified: true });
    decider = user.id;
    await addProjectMember(w.projectId, decider, 'admin');
    await db.execute(sql`
      INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
      VALUES ('rocketchat', ${namespaceFromServerUrl(w.stand.serverUrl)}, 'u-tuyen', 'tuyen', ${decider}, 'channel_email_match')`);
  });

  it('is marked in the note, held on their bell, and told in a direct message the agent writes, the thread post taken as written', async () => {
    const open = await ask(
      'Cut the 0.40.0 release?',
      new Date(morning.getTime() + 216 * HOUR - 40 * HOUR),
    );
    const day = new Date(morning.getTime() + 216 * HOUR);
    const { handed, outs } = await runMorning(day, async (note) => {
      const link = linkOf(note.text, 1);
      return {
        // the old behaviour: @-mentioning the decider the thread's room does not hold, which core
        // once refused; it is the agent's word now, so it goes out, and the note is what teaches
        finding: `@alice @tuyen cắt bản 0.40.0 đang chờ chị, [việc này](${link}).`,
        direct: [{ to: 'tuyen', text: `Chị ơi, [cắt bản 0.40.0](${link}) đang chờ chị quyết.` }],
      };
    });
    const note = handed[0]?.text ?? '';
    expect(note).toContain('tuyen (not in this thread');
    expect(note).toContain('@alice');
    expect(note).not.toContain('@tuyen');
    expect(note).toContain('direct: [{ to: <their chat name>, text }]');
    expect(note).not.toContain('could not be read');
    expect(outs[0], JSON.stringify(outs[0])).toMatchObject({ posted: expect.any(String) });
    expect(outs[0]).toMatchObject({ told: ['tuyen'] });
    const thread = await projectThread();
    expect(w.threadLines(ops, thread).some((l) => l.text.includes('@tuyen'))).toBe(true);
    const dm = w.stand.linesIn('D-tuyen').filter((l) => l.text.includes('cắt bản 0.40.0'));
    expect(dm).toHaveLength(1);
    expect(dm[0]?.text).toContain(`/projects/${slug}/issues/${issueId}`);
    // her own bell holds the wait too, with its page, as the backstop
    const bell = await outsiderBell(decider);
    expect(bell).toHaveLength(1);
    expect(bell[0]?.body).toContain('Cut the 0.40.0 release?');
    expect(bell[0]?.body).toContain(`/projects/${slug}/issues/${issueId}`);
    expect((await answer(open)).status).toBe(200);
  });

  it('refuses by name a direct message to anyone the reminder does not mark as outside, and posts nothing', async () => {
    const open = await ask(
      'Cut the 0.41.0 release?',
      new Date(morning.getTime() + 240 * HOUR - 40 * HOUR),
    );
    const day = new Date(morning.getTime() + 240 * HOUR);
    const before = w.stand.linesIn('D-alice').length;
    const { outs } = await runMorning(day, async (note) => {
      const link = linkOf(note.text, 1);
      return {
        finding: `Chị tuyen còn một việc chờ: [cắt bản 0.41.0](${link}).`,
        // alice reads the thread: a direct message to her is not a wait's reach
        direct: [{ to: 'alice', text: `Anh ơi, [cắt bản 0.41.0](${link}) đang chờ.` }],
      };
    });
    expect(code(outs[0]), JSON.stringify(outs[0])).toBe('SUPPORT_REMINDER_DIRECT_NOT_OWED');
    expect(JSON.stringify(outs[0])).toContain('@alice');
    expect(w.stand.linesIn('D-alice')).toHaveLength(before);
    const thread = await projectThread();
    expect(w.threadLines(ops, thread).some((l) => l.text.includes('cắt bản 0.41.0'))).toBe(false);
    expect((await answer(open)).status).toBe(200);
  });

  it('says in the note that the room members could not be read, and marks no owner as inside or outside', async () => {
    const open = await ask(
      'Cut the 0.42.0 release?',
      new Date(morning.getTime() + 264 * HOUR - 40 * HOUR),
    );
    const day = new Date(morning.getTime() + 264 * HOUR);
    members.down = true;
    try {
      const { handed } = await runMorning(day, async () => ({ finding: null }));
      const note = handed[0]?.text ?? '';
      // the old behaviour: an unreadable list read every owner as inside, silently
      expect(note).toContain('member list could not be read');
      expect(note).not.toContain('not in this thread');
      expect(note).toContain('@tuyen');
      expect(note).not.toContain('direct: [{ to:');
    } finally {
      members.down = false;
    }
    expect((await answer(open)).status).toBe(200);
  });
});

describe('ISS-2288: a morning reminder in a working room its master voices', () => {
  it('is recorded in the room for its master, never refused on the bell for a missing session', async () => {
    const tiles = await ask(
      'Swap the homepage tiles?',
      new Date(morning.getTime() + 312 * HOUR - 40 * HOUR),
    );
    await db.execute(sql`UPDATE support_rooms SET session_id = NULL WHERE rid = ${ops}`);
    await db.execute(
      sql`UPDATE integration_bindings SET config = config || ${JSON.stringify({ masterVoice: { projects: [slug] } })}::jsonb WHERE id = ${opsBinding}::uuid`,
    );
    try {
      forgetSettledMornings();
      const fired = await fireWaitReminders(new Date(morning.getTime() + 312 * HOUR));
      const refused = await rows<{ body: string }>(sql`
        SELECT body FROM notifications
         WHERE project_id = ${w.projectId}::uuid AND type = 'ops_alert' AND resolved_at IS NULL
           AND body LIKE '%SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE%'`);
      expect(refused, 'a voiced room is no missing session').toEqual([]);
      expect(fired).toBe(1);
      const carried = await rows<{ note: string; voiced: unknown }>(sql`
        SELECT input ->> 'note' AS note, output -> 'voiced' AS voiced FROM support_actions
         WHERE room_id IN (SELECT id FROM support_rooms WHERE rid = ${ops})
           AND kind = 'message_in' AND thread LIKE ${`check:waits-${slug}:%`}
           AND input ->> 'note' LIKE '%Swap the homepage tiles%'`);
      expect(carried).toHaveLength(1);
      expect(carried[0]?.voiced).not.toBeNull();
    } finally {
      await db.execute(
        sql`UPDATE integration_bindings SET config = config - 'masterVoice' WHERE id = ${opsBinding}::uuid`,
      );
      expect((await answer(tiles)).status).toBe(200);
    }
  });
});

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
  process.env.CORS_ORIGINS = 'https://web.forge.test';
});
// a room whose member list leaves out the chat names in `omit`
const members = vi.hoisted(() => ({ omit: new Set<string>() }));
vi.mock('../../src/integrations/rocketchat/rest-client.js', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../../src/integrations/rocketchat/rest-client.js')>();
  return {
    ...real,
    fetchRoomMembers: (...a: Parameters<typeof real.fetchRoomMembers>) =>
      real
        .fetchRoomMembers(...a)
        .then((m) => m?.filter((one) => !members.omit.has(one.username)) ?? null),
  };
});

import { db } from '../../src/db/client.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { addProjectMember, createTestUser } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import { HOUR, linkOf, reminderWorld } from '../helpers/wait-reminder-world.js';

// @direct-test-of packages/core/src/support/wait-reminder.ts
// @direct-test-of packages/core/src/support/wait-reminder-waits.ts
// @direct-test-of packages/core/src/support/wait-reminder-reach.ts
// @direct-test-of packages/core/src/support/wait-reminder-post.ts

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new AgentWorld();
let slug = '';
let morning = new Date();

const rw = reminderWorld(w);
const { state, ask, answer, runMorning } = rw;

beforeAll(async () => {
  await rw.open();
  ({ slug, morning } = state);
}, 120_000);

afterAll(() => w.stop());

beforeEach(() => {
  w.box.model = async () => {};
});

describe('FB-1544 (ISS-2395 c8, c9): the sidcorp-mail reminder marks outside only a known chat account the room omits', () => {
  const opened: string[] = [];

  beforeAll(async () => {
    const ns = namespaceFromServerUrl(w.stand.serverUrl);
    const person = async (name: string) => {
      const u = await createTestUser({ verified: true, email: `${name}@sidcorp.test` });
      await db.execute(sql`UPDATE users SET display_name = ${name} WHERE id = ${u.id}::uuid`);
      await addProjectMember(w.projectId, u.id, 'admin');
      opened.push(u.id);
      return u.id;
    };
    const chuong = await person('chuongld');
    await db.execute(sql`
      INSERT INTO speaker_link_namings (project_id, source, external_namespace, external_id, external_label, user_id, named_by, reason)
      VALUES (NULL, 'rocketchat', ${ns}, 'u-carol', 'carol', ${chuong}::uuid, ${w.ownerId}::uuid, 'he is carol on the chat server')`);
    await person('thanhnh');
    const bob = await person('bobby');
    await db.execute(sql`
      INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
      VALUES ('rocketchat', ${ns}, 'u-bob', NULL, ${bob}::uuid, 'channel_email_match')`);
  });

  afterAll(async () => {
    for (const id of opened) {
      await db.execute(
        sql`DELETE FROM project_members WHERE project_id = ${w.projectId}::uuid AND user_id = ${id}::uuid`,
      );
    }
  });

  it('marks nobody it knows no chat name for as unable to read, nor a named member as outside, and refuses a direct message to the unnamed naming her bell', async () => {
    const open = await ask(
      'Point the sidcorp-mail MX at the new relay?',
      new Date(morning.getTime() + 336 * HOUR - 40 * HOUR),
    );
    const day = new Date(morning.getTime() + 336 * HOUR);
    const { handed, outs } = await runMorning(day, async (note) => ({
      finding: `Còn một việc chờ: [đổi MX](${linkOf(note.text, 1)}).`,
      direct: [{ to: 'thanhnh', text: `Chị ơi, [đổi MX](${linkOf(note.text, 1)}) đang chờ chị.` }],
    }));
    const note = handed[0]?.text ?? '';
    const owed = note.split('\n').find((l) => l.startsWith('1. ')) ?? '';
    expect(owed).toContain('@carol');
    expect(owed).not.toContain('carol (not in this thread');
    expect(owed).not.toContain('chuongld (not in this thread');
    expect(owed).toContain('thanhnh (no chat name known to Forge');
    expect(owed).not.toContain('thanhnh (not in this thread');
    expect(note).toContain('Forge knows no chat name for thanhnh');
    expect(note).toContain(`/projects/${slug}`);
    expect(code(outs[0]), JSON.stringify(outs[0])).toBe('SUPPORT_REMINDER_DIRECT_NO_CHAT_NAME');
    const said = JSON.stringify(outs[0]);
    expect(said).toContain('Forge knows no chat name for thanhnh');
    expect(said).toContain('Forge bell');
    expect(said).not.toContain('nobody');
    expect(w.stand.linesIn('D-thanhnh')).toEqual([]);
    expect((await answer(open)).status).toBe(200);
  });

  it('takes a direct message to every owner it marks as outside, one known by a link with no chat name label included', async () => {
    const open = await ask(
      'Retire the old sidcorp-mail relay?',
      new Date(morning.getTime() + 360 * HOUR - 40 * HOUR),
    );
    const day = new Date(morning.getTime() + 360 * HOUR);
    members.omit.add('bob');
    try {
      const { handed, outs } = await runMorning(day, async (note) => ({
        finding: null,
        direct: [
          { to: 'u-bob', text: `Anh ơi, [tắt relay cũ](${linkOf(note.text, 1)}) đang chờ.` },
        ],
      }));
      const note = handed[0]?.text ?? '';
      expect(note).toContain('u-bob (not in this thread');
      expect(note).toMatch(/\(to: [^)]*u-bob/);
      expect(outs[0], JSON.stringify(outs[0])).toMatchObject({ told: ['u-bob'] });
      expect(w.stand.linesIn('D-bob').some((l) => l.text.includes('tắt relay cũ'))).toBe(true);
    } finally {
      members.omit.delete('bob');
    }
    expect((await answer(open)).status).toBe(200);
  });
});

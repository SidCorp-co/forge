import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { ChannelWorld, carol, code } from '../helpers/support-channel.js';
import type { Member } from '../helpers/support-world.js';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

// ISS-1834: the room's notebook, the channel record's decisions and waits, as its agent writes them.

const w = new ChannelWorld();

beforeAll(async () => {
  await w.open();
  const put = await w.confirm('carol', { roles: ['technical'], askFor: 'DNS and the mail hosts' });
  if (put.status !== 200) throw new Error(`seeding @carol: ${JSON.stringify(put.body)}`);
  expect((await w.confirm('bob', { roles: ['user'] })).status).toBe(200);
}, 120_000);

afterAll(() => w.stop());

describe('ISS-1834: a room keeps a notebook in its channel record', () => {
  // ISS-1834: the room's notebook is the channel record's: decisions and waits, each dated, sourced and
  // rechecked, scoped to this channel, capped, and replaced rather than stood beside
  it('keeps a decider’s decision and an open wait in the notebook, replacing one by its mark and refusing past the cap', async () => {
    const note = (who: Member, text: string, extra: Record<string, unknown>) =>
      w.ask(who, text, (m, act) =>
        act({ action: 'rule', thread: m.thread, message: m.message, text, ...extra }),
      );
    const noteRows = async () =>
      (
        (await w.channel()).ruleRows as {
          id: string;
          kind: string;
          recheck: string | null;
          text: string;
          message: string;
        }[]
      ).filter((r) => r.kind !== 'rule');
    const decided = await note(carol, 'The export layout is approved', {
      entry: 'decision',
      text: 'The export layout is approved.',
      recheck: 'after the 20/12 release',
    });
    expect(decided.out?.isError, JSON.stringify(decided.out)).toBe(false);
    expect(await noteRows()).toEqual([
      expect.objectContaining({
        kind: 'decision',
        recheck: 'after the 20/12 release',
        message: decided.id,
      }),
    ]);
    // a decision names when it is read again: refused by name, nothing stored
    const bare = await note(carol, 'Scope is the monthly report', { entry: 'decision' });
    expect(code(bare.out)).toBe('SUPPORT_NOTE_RECHECK');
    expect(await noteRows()).toHaveLength(1);
    // a product user's word is no decision, but what they owe is a wait the agent may keep
    const notDecider = await note(w.chat.bob, 'I decide the scope', {
      entry: 'decision',
      recheck: 'never',
    });
    expect(code(notDecider.out)).toBe('SUPPORT_RULE_AUTHOR');
    const waiting = await note(w.chat.bob, 'I will send the file tomorrow', {
      entry: 'wait',
      recheck: 'tomorrow noon',
    });
    expect(waiting.out?.isError, JSON.stringify(waiting.out)).toBe(false);
    const waitMark = String(waiting.out?.mark ?? '');
    expect(await noteRows()).toHaveLength(2);
    // an answered wait is replaced by its mark and retired, never left beside the new entry
    const unknown = await note(carol, 'File came', {
      entry: 'decision',
      recheck: 'later',
      replaces: 'deadbeef',
    });
    expect(code(unknown.out)).toBe('SUPPORT_NOTE_UNKNOWN');
    const settled = await note(carol, 'The file came in', {
      entry: 'decision',
      recheck: 'when the layout changes',
      replaces: waitMark,
    });
    expect(settled.out?.isError, JSON.stringify(settled.out)).toBe(false);
    expect((await noteRows()).map((r) => r.kind)).toEqual(['decision', 'decision']);
    // the cap: 40 live entries, the next refused by name until one is retired
    const [{ id: channelId } = { id: '' }] = await rows<{ id: string }>(sql`
      SELECT id FROM support_channels WHERE project_id = ${w.projectId}::uuid LIMIT 1`);
    await db.execute(sql`
      INSERT INTO support_channel_rules (channel_id, kind, text, recheck, author, message_id, thread)
      SELECT ${channelId}::uuid, 'wait', 'filler ' || g, 'later', 'carol', 'filler-' || g, 'filler'
      FROM generate_series(1, 38) g`);
    const full = await note(carol, 'One more decision', { entry: 'decision', recheck: 'later' });
    expect(code(full.out)).toBe('SUPPORT_NOTEBOOK_FULL');
    await db.execute(sql`DELETE FROM support_channel_rules WHERE message_id LIKE 'filler-%'`);
    const ids = (await noteRows()).map((r) => r.id);
    for (const id of ids) await api(w.owner, 'DELETE', `${w.base()}/${w.rid}/rules/${id}`);
    expect(await noteRows()).toHaveLength(0);
  });
});

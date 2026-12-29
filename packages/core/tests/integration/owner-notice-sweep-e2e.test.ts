// @direct-test-of packages/core/src/support/owner-notice.ts
// @direct-test-of packages/core/src/support/late-promise.ts
// @direct-test-of packages/core/src/support/thread-answer.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import {
  handOwnerNotice,
  lapseOwnerNotice,
  ownerBellOf,
  retryLatePromises,
} from '../../src/support/index.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { api } from '../helpers/api.js';
import { createTestUser, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { reminderWorld } from '../helpers/wait-reminder-world.js';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new AgentWorld();
const rw = reminderWorld(w);

beforeAll(async () => {
  await rw.open();
}, 120_000);

afterAll(() => w.stop());

const written = async (kind: string) =>
  (
    await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM support_actions
       WHERE room_id IN (SELECT id FROM support_rooms WHERE rid = ${rw.state.ops}) AND kind = 'message_in'
         AND input -> 'ownerNotice' ->> 'kind' = ${kind}`)
  )[0]?.n;

const notice = (key: string | undefined, hours: number) => ({
  projectId: w.projectId,
  kind: 'stale-issues',
  ...(key ? { key } : {}),
  lines: [`ISS-1 sat: silent ${hours} h`],
  ask: 'tell the owner',
});

describe('an owner notice is one firing per key', () => {
  it('is handed once whatever hours its lines read, and again for another item', async () => {
    expect(await handOwnerNotice(notice('stale:a:24', 25))).toBe(true);
    expect(await handOwnerNotice(notice('stale:a:24', 26))).toBe(false);
    expect(await handOwnerNotice(notice('stale:b:24', 26))).toBe(true);
    expect(await written('stale-issues')).toBe(2);
  });

  it('without a key a changed line is a new firing, as before', async () => {
    expect(await handOwnerNotice(notice(undefined, 30))).toBe(true);
    expect(await handOwnerNotice(notice(undefined, 31))).toBe(true);
  });

  it('wakes the operations room that holds no session, and writes the notice', async () => {
    await db.execute(sql`UPDATE support_rooms SET session_id = NULL WHERE rid = ${rw.state.ops}`);
    expect(await handOwnerNotice(notice('stale:c:24', 25))).toBe(true);
    const [room] = await rows<{ session_id: string | null }>(
      sql`SELECT session_id FROM support_rooms WHERE rid = ${rw.state.ops}`,
    );
    expect(room?.session_id).not.toBeNull();
  });
});

describe('the check id the notice states is the one the door takes (ISS-1855)', () => {
  it('answers the notice by the id it was handed, and records its one result', async () => {
    await w.settleWarm();
    const outs: { thread: string; out: Record<string, unknown> }[] = [];
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from !== 'forge' || !m.thread.startsWith('check:stale-issues-')) continue;
        const out = await act({
          action: 'check_result',
          check: m.thread,
          finding: null,
        });
        outs.push({ thread: m.thread, out });
      }
    };
    expect(await handOwnerNotice(notice('stale:e:24', 25))).toBe(true);
    await expect.poll(() => outs.length, { timeout: 20_000 }).toBe(1);
    const said = outs[0];
    expect(
      said?.out.isError,
      `${said?.thread} ${String(said?.out.message).slice(0, 200)}`,
    ).not.toBe(true);
  });
});

describe('a late promise', () => {
  const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

  it('is handed again by the sweep until it is written once, then no more', async () => {
    const filed = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/owner-asks`, {
      askedBy: 'roto',
      what: 'em lam 22/12',
      carriedBy: 'forge master',
      dueAt: inDays(3),
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    expect(await written('late-promise')).toBe(1);
    expect(await retryLatePromises()).toBe(0);
    await db.execute(sql`
      DELETE FROM support_actions
       WHERE room_id IN (SELECT id FROM support_rooms WHERE rid = ${rw.state.ops})
         AND input -> 'ownerNotice' ->> 'kind' = 'late-promise'`);
    expect(await retryLatePromises()).toBe(1);
    expect(await written('late-promise')).toBe(1);
    expect(await retryLatePromises()).toBe(0);
  });

  it('rings the person who owns the room binding, not the project creator', async () => {
    const other = await createTestUser({ verified: true });
    await db.execute(sql`
      UPDATE integration_connections SET owner_type = 'user', owner_id = ${other.id}::uuid
       WHERE id IN (SELECT connection_id FROM integration_bindings WHERE project_id = ${w.projectId}::uuid)`);
    expect(await ownerBellOf(w.projectId)).toBe(other.id);
  });
});

describe('an operations room its master voices', () => {
  it('holds no session, and the notice is recorded for the master and woken, never dropped', async () => {
    await db.execute(sql`UPDATE support_rooms SET session_id = NULL WHERE rid = ${rw.state.ops}`);
    await db.execute(sql`
      UPDATE integration_bindings
         SET config = config || ${JSON.stringify({ masterVoice: { projects: [] } })}::jsonb
       WHERE id IN (SELECT binding_id FROM support_rooms WHERE rid = ${rw.state.ops})`);
    expect(await handOwnerNotice(notice('stale:d:24', 25))).toBe(true);
    const [row] = await rows<{ voiced: unknown }>(sql`
      SELECT output -> 'voiced' AS voiced FROM support_actions
       WHERE room_id IN (SELECT id FROM support_rooms WHERE rid = ${rw.state.ops})
         AND input -> 'ownerNotice' ->> 'kind' = 'stale-issues' AND external_id LIKE 'check:%'
         AND input ->> 'note' LIKE '%silent 25 h%' AND output ? 'voiced'`);
    expect(row?.voiced).not.toBeNull();
  });

  it('ISS-2283 FB-1727: an outage notice lapses unanswered when the master serves again, so nobody settles it by hand', async () => {
    const outage = {
      projectId: w.projectId,
      kind: 'master-outage',
      key: 'master-outage:fb-1727',
      lines: ['The master is off.'],
      ask: 'tell',
    };
    expect(await handOwnerNotice(outage)).toBe(true);
    const owed = async () =>
      (await roomMessagesOwed(w.projectId)).filter((m) =>
        m.thread.startsWith('check:master-outage-'),
      ).length;
    expect(await owed()).toBe(1);
    const lapse = {
      projectId: w.projectId,
      kind: 'master-outage',
      key: outage.key,
      why: 'serving',
    };
    expect(await lapseOwnerNotice(lapse)).toBe(true);
    expect(await lapseOwnerNotice(lapse), 'a notice lapses once').toBe(false);
    expect(await owed()).toBe(0);
  });

  it('restores the binding', async () => {
    await db.execute(sql`
      UPDATE integration_bindings SET config = config - 'masterVoice'
       WHERE id IN (SELECT binding_id FROM support_rooms WHERE rid = ${rw.state.ops})`);
  });
});

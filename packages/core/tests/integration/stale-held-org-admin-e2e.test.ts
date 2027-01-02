// ISS-2283 c136 (FB-1877...1891): gwork's "waits on chuongld: ...", chuongld only an org owner; c138 (FB-1895):
// sidpeak ISS-263's "waits on digital: ...", digital a chat member of its bound room and no Forge account.
// @direct-test-of packages/core/src/issues/hold-waiters.ts
// @direct-test-of packages/core/src/issues/room-name.ts
// @direct-test-of packages/core/src/issues/call-names.ts
// @direct-test-of packages/core/src/issues/stale.ts
// @direct-test-of packages/core/src/masters/owed-stale.ts
// @direct-test-of packages/core/src/support/chat-names.ts
// @direct-test-of packages/core/src/issues/chat-names-port.ts
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { encryptJson } from '../../src/integrations/vault.js';
import { holdWaitersOf } from '../../src/issues/index.js';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

type Who = 'creator' | 'box';
let say: (who: Who, method: string, path: string, body?: unknown) => Promise<Reply>;
let projectId = '';
let runnerId = '';
let creatorId = '';
let seq = 600;

const HOUR = 3_600_000;
const until = new Date(Date.now() + 5 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const gworkHold = {
  decision:
    'waits on chuongld: his own ask for the 0.90.0 production release (prod-release-only-on-owner-ask). The work is merged on dev.',
  why: 'Nothing left to build in gwork. Release 0.90.0 is held by decision to 2027-01-06; the master does not ask him for it.',
};
const namesNobody = {
  decision:
    'Landed on dev at 9833db52a and rides draft 0.90.0, which moves it to awaiting_release at its cut.',
  why: 'Nothing left to build: the work is merged on dev and only a release moves it on.',
};

const sidpeakHold = {
  decision:
    'waits on digital: captures from iPhone build 10 of the attendance screen, asked for in #SIDPEAK-Dev.',
  why: 'The fix is on TestFlight build 10; only his captures from a real iPhone confirm it.',
};

/** `own` is the user id Forge's own bot signs with on the room's connection. */
async function bindRoom(
  rid: string,
  members: Record<string, string[]>,
  own = 'bot',
): Promise<{ connectionId: string; bindingId: string }> {
  const connectionId = randomUUID();
  const bindingId = randomUUID();
  await db.execute(sql`
    INSERT INTO integration_connections (id, owner_type, owner_id, provider, active, config, secrets_enc)
    VALUES (${connectionId}, 'user', ${creatorId}, 'rocketchat', true,
            ${JSON.stringify({ serverUrl: 'https://chat.invalid' })}::jsonb,
            ${encryptJson({ authToken: 'x', userId: own })})`);
  await db.execute(sql`
    INSERT INTO integration_bindings (id, connection_id, project_id, provider, role, active, label, config)
    VALUES (${bindingId}, ${connectionId}, ${projectId}, 'rocketchat', 'service', true, ${rid},
            ${JSON.stringify({ rids: [rid] })}::jsonb)`);
  const channelId = randomUUID();
  await db.execute(sql`
    INSERT INTO support_channels (id, project_id, rid) VALUES (${channelId}, ${projectId}, ${rid})`);
  for (const [username, roles] of Object.entries(members)) {
    await db.execute(sql`
      INSERT INTO support_channel_members (channel_id, username, roles, state)
      VALUES (${channelId}, ${username}, ${sql.raw(`ARRAY[${roles.map((r) => `'${r}'`).join(',')}]`)}::text[], 'inferred')`);
  }
  return { connectionId, bindingId };
}

/** A member heard writing in the bound room, under the display name the chat server gave them. */
async function heard(
  rid: string,
  bound: { connectionId: string; bindingId: string },
  username: string,
  displayName: string,
): Promise<void> {
  const [room] = await db.execute<{ id: string }>(sql`
    INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, principal_user_id)
    VALUES (${projectId}, ${bound.bindingId}, ${bound.connectionId}, ${rid}, ${creatorId})
    RETURNING id`);
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input)
    VALUES (${String(room?.id)}, ${projectId}, 't-heard', 'message_in', 'member', ${`rc:${username}`}, ${username},
            ${JSON.stringify({ text: 'build 12 is on my phone', displayName })}::jsonb)`);
}

async function issue(silentHours: number): Promise<{ id: string; key: string }> {
  seq += 1;
  return createTestIssue(projectId, creatorId, seq, {
    status: 'in_progress',
    createdAt: new Date(Date.now() - silentHours * HOUR),
  });
}

async function decide(
  issueId: string,
  words: { decision: string; why: string },
): Promise<Record<string, unknown>> {
  const res = await say('creator', 'POST', `/api/issues/${issueId}/events`, {
    kind: 'decision',
    contract: 1,
    fields: [
      { key: 'decision', value: words.decision },
      { key: 'why', value: words.why },
      { key: 'until', value: until },
    ],
  });
  expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
  return res.json as Record<string, unknown>;
}

const heldNamingNobody = async (at = new Date()): Promise<string[]> => {
  const { staleIssuesOf } = await import('../../src/issues/stale.js');
  return (await staleIssuesOf(projectId, at)).filter((s) => s.heldUntil).map((s) => s.key);
};

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const { mintPat } = await import('../../src/credentials/pat.js');
  creatorId = (await createTestUser({ verified: true })).id;
  const project = await createTestProject(creatorId);
  projectId = project.id;
  const owner = await createTestUser({ verified: true, email: `ld.chuong@${randomUUID()}.test` });
  await db.execute(sql`UPDATE users SET display_name = 'Lê Đức Chương' WHERE id = ${owner.id}`); // i18n-allow: a Vietnamese display name with accents
  await db.execute(sql`
    INSERT INTO organization_members (org_id, user_id, role, handle)
    VALUES (${project.orgId}, ${owner.id}, 'owner', 'chuongld')`);
  const deviceId = await createTestDevice(creatorId);
  runnerId = await bindTestRunner(projectId, deviceId);
  say = requester(app, {
    creator: await signUserToken(creatorId),
    box: (
      await mintPat({
        permissions: ['*'],
        userId: creatorId,
        name: 'box',
        deviceId,
        projectIds: [projectId],
      })
    ).plaintext,
  }) as typeof say;
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe("a hold that waits on the org's owner by his handle leaves the unnamed-hold line (c136)", () => {
  it('reads twelve rows held "waits on chuongld: ..." as naming him, and warns on none', async () => {
    const rows = [];
    for (let i = 0; i < 12; i++) rows.push(await issue(13 + i));
    for (const r of rows) {
      const written = await decide(r.id, gworkHold);
      expect(written.warnings, r.key).toBeUndefined();
    }
    const listed = await heldNamingNobody();
    for (const r of rows) expect(listed, r.key).not.toContain(r.key);
  });

  it('reads two rows with the same words alike, whichever has sat 12 hours', async () => {
    const silent = await issue(13);
    const fresh = await issue(1);
    await decide(silent.id, gworkHold);
    await decide(fresh.id, gworkHold);
    for (const at of [new Date(), new Date(Date.now() + 13 * HOUR)]) {
      const listed = await heldNamingNobody(at);
      expect(listed, at.toISOString()).not.toContain(silent.key);
      expect(listed, at.toISOString()).not.toContain(fresh.key);
    }
  });

  it('reads only the newest decision: a restatement naming him holds, one naming nobody lists', async () => {
    const restated = await issue(17);
    await decide(restated.id, namesNobody);
    await decide(restated.id, { ...gworkHold, why: `${gworkHold.why} Restates the earlier hold.` });
    const lapsed = await issue(17);
    await decide(lapsed.id, gworkHold);
    await decide(lapsed.id, namesNobody);
    const listed = await heldNamingNobody();
    expect(listed).not.toContain(restated.key);
    expect(listed).toContain(lapsed.key);
  });

  it('holds a date-only wait and keeps a hold naming nobody listed, warned at the door', async () => {
    const dated = await issue(14);
    await decide(dated.id, {
      decision: 'waits only on its date: the 0.90.0 cut falls due by then',
      why: 'nothing left to build',
    });
    const nobody = await issue(14);
    const written = await decide(nobody.id, namesNobody);
    expect(String(written.warnings)).toContain('DECISION_HOLD_NAMES_NO_WAITER');
    const listed = await heldNamingNobody();
    expect(listed).not.toContain(dated.key);
    expect(listed).toContain(nobody.key);
  });

  it('c138: reads "waits on digital: ..." as naming him once the bound room records him, and a bot named so stays unnamed', async () => {
    const held = await issue(13);
    const before = await decide(held.id, sidpeakHold);
    // red before: digital is no Forge account, so the hold named nobody at the door and on the list
    expect(String(before.warnings)).toContain('DECISION_HOLD_NAMES_NO_WAITER');
    expect(await heldNamingNobody()).toContain(held.key);
    await bindRoom('SIDPEAK-Dev-rid', { digital: ['user'], sidbot: ['bot'] }, 'sidbot');
    const after = await decide(held.id, sidpeakHold);
    expect(after.warnings).toBeUndefined();
    expect(await heldNamingNobody()).not.toContain(held.key);
    const bot = await issue(13);
    await decide(bot.id, { ...sidpeakHold, decision: 'waits on sidbot: its nightly export.' });
    expect(await heldNamingNobody()).toContain(bot.key);
  });

  it('c138: reads a member the record also infers a bot as a person, by username or display name', async () => {
    const byName = await issue(13);
    const byShown = await issue(13);
    const jarvisHold = {
      decision: 'waits on Jarvis: his look at build 12 on a real phone.',
      why: 'Only his look confirms the fix.',
    };
    await decide(byName.id, jarvisHold);
    await decide(byShown.id, { ...jarvisHold, decision: 'waits on khoa: his look at build 12.' });
    const bound = await bindRoom('sidchat-ai-rid', { jarvis: ['technical', 'bot'] });
    expect(await heldNamingNobody()).not.toContain(byName.key);
    expect(await heldNamingNobody()).toContain(byShown.key);
    await heard('sidchat-ai-rid', bound, 'hieu.tm', 'Khoa');
    expect(await heldNamingNobody()).not.toContain(byShown.key);
  });

  it('c138: reads a later waiter in a list, "waits on A, then B"', async () => {
    const listed = await issue(13);
    await decide(listed.id, {
      ...sidpeakHold,
      decision: 'waits on Sidbot, then Lucy: the export, then her review.',
    });
    expect(await heldNamingNobody()).not.toContain(listed.key);
    const botsOnly = await issue(13);
    await decide(botsOnly.id, {
      ...sidpeakHold,
      decision: 'waits on sidbot, then the next batch: its export.',
    });
    expect(await heldNamingNobody()).toContain(botsOnly.key);
  });

  it("c145: reads a hold on another team's bot in the rooms as naming its waiter, shown as an agent, and the person after it", async () => {
    const onJarvis = await issue(13);
    const thenLucy = await issue(13);
    const jarvisHold = {
      decision: 'waits on Jarvis: the login fix checked on the staging app.',
      why: 'SidChat ISS-641: only its check closes the fix.',
    };
    await bindRoom(
      'sidchat-c145-rid',
      { jarvis: ['bot'], lucy: ['user'], sidchat: ['bot'] },
      'sidchat',
    );
    const first = await decide(onJarvis.id, jarvisHold);
    const second = await decide(thenLucy.id, {
      decision: 'waits on Jarvis, then Lucy: its export, then her review.',
      why: 'SidChat ISS-731: both are owed before the release.',
    });
    expect(first.warnings).toBeUndefined();
    expect(second.warnings).toBeUndefined();
    const listed = await heldNamingNobody();
    expect(listed).not.toContain(onJarvis.key);
    expect(listed).not.toContain(thenLucy.key);
    const waiters = (await holdWaitersOf(projectId)).filter((w) => w.issueId === thenLucy.id);
    expect(waiters).toEqual([
      { issueId: thenLucy.id, who: 'Jarvis', agent: true },
      { issueId: thenLucy.id, who: 'Lucy' },
    ]);
    const own = await issue(13);
    const mine = await decide(own.id, {
      ...jarvisHold,
      decision: 'waits on Sidchat: its nightly export.',
    });
    expect(String(mine.warnings)).toContain('DECISION_HOLD_NAMES_NO_WAITER');
    expect(String(mine.warnings)).toContain(
      "another team's bot in the project's rooms is a waiter",
    );
    expect(await heldNamingNobody()).toContain(own.key);
  });

  it("the master's brief names only the hold that names nobody", async () => {
    const answer = ok(
      await say('box', 'POST', '/api/devices/me/master-session/verdict', {
        projectId,
        runnerId,
        facts: {
          restarting: null,
          terminal: true,
          standing: 'proceed',
          pane: 'absent',
          capability: null,
          serversReadable: true,
          work: { poolWaits: false, jobPanes: 0 },
          conversation: { id: null, transcript: 'absent', elsewhere: 'none' },
          placement: null,
          holding: { kind: 'nothing' },
          turn: { kind: 'ended' },
          idle: {
            noWorkForSeconds: 0,
            pane: null,
            children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
          },
          limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
          nudge: { last: null, since: 'unreported' },
        },
      }),
    );
    const line = String(answer.work.owedLine);
    expect(line).toContain('5 issues are held by a dated decision that does not say whom');
  });
});

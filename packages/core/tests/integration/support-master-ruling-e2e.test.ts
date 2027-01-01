import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import {
  RUN_GROUP_METADATA_KEY,
  RUN_ISSUE_STATUSES_METADATA_KEY,
} from '@forge/contracts/agent-sessions';
import { mintPat } from '../../src/credentials/pat.js';
import { deviceTokenNameFor, workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { api } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

// @direct-test-of packages/core/src/support/master-ruling.ts
// @direct-test-of packages/core/src/support/master-record-route.ts
// @direct-test-of packages/core/src/support/owner-forge-act.ts
// @direct-test-of packages/core/src/support/owner-ruling-act.ts
// @direct-test-of packages/core/src/support/access.ts
// @direct-test-of packages/core/src/support/acts.ts
// @direct-test-of packages/core/src/project-config/variables-rules.ts
// @direct-test-of packages/core/src/support/tier-approval.ts
// @direct-test-of packages/core/src/support/names-the-act.ts
// @direct-test-of packages/core/src/project-config/tier-approvals.ts
// ISS-2354 (FB-1750): a ruling typed in a room the master voices had no door; the master records it.

const SECRET = 'relay_pw_protected_by_ruling';
const ACT = 'Use the mail relay password for the node rollout';

const w = new SupportWorld();
let chat: StandInRocketChat;
let slug = '';
let admin = '';
let runBox = '';
let runBoxToken = '';
let issueKey = '';
let issueId = '';
/** The master's own credential: a token fenced to its project, as a box's master holds one. */
let masterToken = '';

const recorded = (id: string) =>
  rows(sql`SELECT 1 FROM support_actions WHERE external_id = ${id} AND kind = 'message_in'`);
const door = (path: string, body: unknown, as = masterToken) =>
  api(as, 'POST', `/api/projects/${w.projectId}/support/${path}`, body);

async function said(who: typeof chat.alice, text: string): Promise<string> {
  const id = await chat.say(who, text);
  await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
  return id;
}

const rule = (
  message: string,
  act: 'issue.rule_production' | 'issue.rule',
  environment: string,
  as = masterToken,
) =>
  door(
    'master-rulings',
    {
      rid: chat.rid,
      thread: message,
      message,
      project: slug,
      act,
      item: issueKey,
      ruling: { act: ACT, environment },
    },
    as,
  );

const decisions = async (id: string) =>
  rows<{
    id: string;
    actor_type: string;
    actor_id: string;
    actor_agency: string;
    payload: { fields: { key: string; value: string }[] };
  }>(sql`
    SELECT id, actor_type, actor_id, actor_agency, payload FROM activity_log
     WHERE issue_id = ${id} AND action = 'record.decision' ORDER BY created_at`);

const fieldsOf = (d: { payload: { fields: { key: string; value: string }[] } } | undefined) =>
  Object.fromEntries((d?.payload.fields ?? []).map((f) => [f.key, f.value]));

async function declaredRun(key: string): Promise<string> {
  const boxRunId = randomUUID();
  const runId = randomUUID();
  const metadata = {
    boxRunId,
    [RUN_GROUP_METADATA_KEY]: [key],
    [RUN_ISSUE_STATUSES_METADATA_KEY]: { [key]: 'in_progress' },
  };
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, metadata)
    VALUES (${runId}, ${w.projectId}, 'system', 'running', now(), ${JSON.stringify(metadata)}::jsonb)`);
  await db.execute(sql`
    INSERT INTO agent_sessions (project_id, device_id, pipeline_run_id, kind, status, started_at, created_at)
    VALUES (${w.projectId}, ${runBox}, ${runId}, 'run_session', 'running', now(), now())`);
  return boxRunId;
}

const readKey = (run: string) =>
  api(runBoxToken, 'GET', `/api/jobs/${run}/variables/production?key=RELAY_PW`);

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  // alice, the owner the voiced room's grant names, is a project admin in Forge; bob is a viewer
  admin = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, admin, 'admin');
  const viewer = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, viewer, 'viewer');
  const namespace = new URL(chat.serverUrl).host;
  for (const [member, userId] of [
    [chat.alice, admin],
    [chat.bob, viewer],
  ] as const) {
    await db.execute(sql`
      INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
      VALUES ('rocketchat', ${namespace}, ${member.userId}, ${member.username}, ${userId}, 'channel_email_match')`);
  }
  await w.bindTarget({
    rids: [chat.rid],
    masterVoice: {
      projects: [slug],
      readers: 'users',
      grants: { abilities: [], owner: chat.alice.userId },
    },
  });
  await seedProjectDocument(w.projectId, w.ownerId, {
    defaultBranch: 'dev',
    environments: {
      stg: { tier: 'staging', deploysFrom: 'release/stg', deployment: { mode: 'external' } },
      production: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
    },
  });
  const added = await api(w.owner, 'POST', `/api/projects/${w.projectId}/variables`, {
    key: 'RELAY_PW',
    value: SECRET,
    environment: 'production',
    secret: true,
    protected: true,
  });
  expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
  const issue = await createTestIssue(w.projectId, w.ownerId, 7075, {
    status: 'open',
    createdAt: new Date(),
  });
  issueKey = issue.key;
  issueId = issue.id;
  masterToken = (
    await mintPat({
      userId: w.ownerId,
      name: 'forge-master',
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [w.projectId],
      onBehalfOf: w.ownerId,
    })
  ).plaintext;
  runBox = await createTestDevice(w.ownerId);
  await bindTestRunner(w.projectId, runBox);
  runBoxToken = (
    await mintPat({
      userId: w.ownerId,
      name: deviceTokenNameFor(runBox),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [],
      onBehalfOf: w.ownerId,
      deviceId: runBox,
    })
  ).plaintext;
}, 120_000);

afterAll(() => w.stop());

describe('ISS-2354: a ruling said in a room the master voices is recorded by the master', () => {
  it('c2: the room act refused to the master names the master door and the call to make', async () => {
    const message = await said(chat.alice, 'ok, cho run dùng mật khẩu relay trên production');
    const out = await door('session/forge-acts', {
      thread: message,
      message,
      project: slug,
      act: 'issue.rule_production',
      item: issueKey,
      ruling: { act: ACT, environment: 'production' },
    });
    expect(refusalCodes(out.body)).toEqual(['SUPPORT_NOT_THE_ROOM_SESSION']);
    const words = JSON.stringify(out.body);
    expect(words).toContain(`POST /api/projects/${w.projectId}/support/master-rulings`);
    expect(words).toContain(message);
    expect(words).toContain(issueKey);
    expect(words).toContain('issue.rule_production');
    expect(await decisions(issueId)).toEqual([]);
  });

  it('c3: a message by someone who is not the owner the grant names, nor a project admin, is refused by name', async () => {
    const message = await said(chat.bob, 'anh ấy bảo ok, dùng mật khẩu relay đi');
    const out = await rule(message, 'issue.rule_production', 'production');
    expect(refusalCodes(out.body), JSON.stringify(out.body)).toEqual(['PERMISSION_FORBIDDEN']);
    expect(JSON.stringify(out.body)).toContain("one of the project's admins gives it");
    expect(await decisions(issueId)).toEqual([]);
  });

  it("c3: the owner's word where his own account holds no project.admin is refused, naming it", async () => {
    await db.execute(sql`
      UPDATE project_members SET role = 'member' WHERE project_id = ${w.projectId} AND user_id = ${admin}`);
    try {
      const message = await said(chat.alice, 'ok dùng mật khẩu relay');
      const out = await rule(message, 'issue.rule_production', 'production');
      expect(refusalCodes(out.body), JSON.stringify(out.body)).toEqual(['PERMISSION_FORBIDDEN']);
      expect(JSON.stringify(out.body)).toContain('project.admin');
      expect(await decisions(issueId)).toEqual([]);
    } finally {
      await db.execute(sql`
        UPDATE project_members SET role = 'admin' WHERE project_id = ${w.projectId} AND user_id = ${admin}`);
    }
  });

  it('c3: a room the project holds no binding for is refused by name', async () => {
    const message = await said(chat.alice, 'ok relay');
    const out = await door('master-rulings', {
      rid: 'NOSUCHROOM',
      thread: message,
      message,
      project: slug,
      act: 'issue.rule_production',
      item: issueKey,
      ruling: { act: ACT, environment: 'production' },
    });
    expect(refusalCodes(out.body)).toEqual(['SUPPORT_ROOM_UNKNOWN']);
  });

  it('c4: issue.rule naming a production environment is refused, naming issue.rule_production', async () => {
    const message = await said(chat.alice, 'ok chạy trên production luôn');
    const out = await rule(message, 'issue.rule', 'production');
    expect(refusalCodes(out.body)).toEqual(['SUPPORT_RULING_ENVIRONMENT_IS_PRODUCTION']);
    expect(JSON.stringify(out.body)).toContain('issue.rule_production');
    expect(await decisions(issueId)).toEqual([]);
  });

  it("c4: records the owner's issue.rule for a non-production environment as his", async () => {
    const message = await said(chat.alice, 'ok, chạy sync thật trên stg đi');
    // called from a person's session, holding no token: the speaker's own role still decides
    const out = await rule(message, 'issue.rule', 'stg', w.owner);
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    expect(out.body).toMatchObject({ act: 'issue.rule', key: issueKey, recordedBy: 'master' });
    const [ruling] = await decisions(issueId);
    expect(ruling).toMatchObject({ actor_type: 'user', actor_id: admin, actor_agency: 'human' });
    const fields = fieldsOf(ruling);
    expect(fields.decision).toBe(`${ACT} (on stg)`);
    expect(fields.production).toBeUndefined();
    expect(fields.why).toContain(message);
    const withdrawn = await api(
      w.owner,
      'POST',
      `/api/issues/${issueId}/events/${ruling?.id}/withdraw`,
      { reason: 'Only the production ruling is under test from here.' },
    );
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(201);
  });

  it("c1 + c5: following the withheld variable's advice, the master records the admin's ruling and the run reads the key", async () => {
    const run = await declaredRun(issueKey);
    const before = await readKey(run);
    expect(before.status, JSON.stringify(before.body)).toBe(403);
    const advice = JSON.stringify(before.body);
    expect(advice).not.toContain(SECRET);
    // the advice names the call for whoever voices the room: the master's door, word for word
    const named = /POST (\/api\/projects\/:id\/support\/master-rulings) \{ ([^}]*\}) \}/.exec(
      advice.replace(/\\"/g, '"'),
    );
    expect(named, advice).not.toBeNull();
    expect(advice).toContain('support.owner_forge_act');
    const path = String(named?.[1]).replace(':id', w.projectId);
    expect(named?.[2]).toContain('act: "issue.rule_production"');

    const message = await said(chat.alice, 'ok, run dùng mật khẩu relay trên production nhé');
    const out = await api(masterToken, 'POST', path, {
      rid: chat.rid,
      thread: message,
      message,
      project: slug,
      act: 'issue.rule_production',
      item: issueKey,
      ruling: { act: ACT, environment: 'production' },
    });
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    expect(out.body).toMatchObject({
      act: 'issue.rule_production',
      key: issueKey,
      project: slug,
      recordedBy: 'master',
    });
    const ruling = (await decisions(issueId)).at(-1);
    expect(ruling).toMatchObject({ actor_type: 'user', actor_id: admin, actor_agency: 'human' });
    const fields = fieldsOf(ruling);
    expect(fields).toMatchObject({ decision: ACT, production: 'production' });
    expect(fields.why).toContain(message);
    expect(fields.why).toContain('run dùng mật khẩu relay trên production');
    expect(fields.why).toContain('recorded by master-rulings');
    const [audit] = await rows<{
      actor_kind: string;
      actor_label: string | null;
      input: { by?: string; message?: string; voice?: string };
    }>(sql`SELECT actor_kind, actor_label, input FROM support_actions
            WHERE project_id = ${w.projectId}::uuid AND tool = 'owner_forge_act' AND kind = 'operation'
            ORDER BY created_at DESC LIMIT 1`);
    expect(audit).toMatchObject({
      actor_kind: 'core',
      actor_label: 'master',
      input: { by: w.ownerId, message, voice: 'master' },
    });

    const after = await readKey(run);
    expect(after.status, JSON.stringify(after.body)).toBe(200);
    expect(after.body).toMatchObject({ variables: [{ key: 'RELAY_PW', value: SECRET }] });
  });

  it('ISS-2418 c3: a room the master does not voice takes its ruling too, recorded as the master', async () => {
    const message = await said(chat.alice, 'ok relay lần nữa');
    const moved = await w.retarget({ masterVoice: undefined, support: { readers: 'users' } });
    expect(moved.status, JSON.stringify(moved.body)).toBeLessThan(300);
    const before = (await decisions(issueId)).length;
    const out = await rule(message, 'issue.rule_production', 'production');
    expect(out.status, JSON.stringify(out.body)).toBeLessThan(300);
    expect(await decisions(issueId)).toHaveLength(before + 1);
  });
});

describe("ISS-2418 c4: a person's word in the room approves the tier act it names", () => {
  let agentToken = '';
  const approve = (message: string, resource: { kind: string; name: string }) =>
    api(agentToken, 'POST', `/api/projects/${w.projectId}/support/tier-approvals`, {
      rid: chat.rid,
      thread: message,
      message,
      act: 'configure',
      resource,
    });
  const profile = (id = 'prod') =>
    api(agentToken, 'PUT', `/api/projects/${w.projectId}/testing-profiles/${id}`, {
      baseRevision: null,
      document: {
        $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
        version: 1,
        id,
        actors: {},
        services: {},
        limits: [],
      },
    });
  const orderTtl = (key = 'ORDER_TTL') =>
    api(agentToken, 'POST', `/api/projects/${w.projectId}/variables`, {
      key,
      value: '30',
      environment: 'production',
      secret: false,
      protected: false,
    });

  beforeAll(async () => {
    const agent = await createTestUser({ kind: 'agent' });
    await addProjectMember(w.projectId, agent.id, 'member');
    await ensureMasterSession({ deviceId: runBox, projectId: w.projectId, name: 'forge-master' });
    agentToken = (
      await mintPat({
        userId: agent.id,
        name: workspaceTokenNameFor(runBox, w.projectId),
        scopes: ['read', 'write'],
        permissions: ['*'],
        projectIds: [w.projectId],
        deviceId: runBox,
      })
    ).plaintext;
    await seedTierPolicy(w.projectId, { allows: { production: { configure: 'approval' } } });
  });

  it('opens testing profile prod and ORDER_TTL on production on an admin’s word, each act recorded with it', async () => {
    expect(refusalCodes((await profile()).body)).toEqual(['TIER_ACT_EXCEEDS']);
    expect(refusalCodes((await orderTtl()).body)).toEqual(['TIER_ACT_EXCEEDS']);
    const word = await said(
      chat.alice,
      'ok, cập nhật testing profile prod và ORDER_TTL = 30 trên production',
    );
    for (const resource of [
      { kind: 'testing-profile', name: 'prod' },
      { kind: 'variable', name: 'ORDER_TTL' },
    ]) {
      const out = await approve(word, resource);
      expect(out.status, JSON.stringify(out.body)).toBe(201);
    }
    const written = await profile();
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    const ttl = await orderTtl();
    expect(ttl.status, JSON.stringify(ttl.body)).toBe(201);
    const acts = await rows<{ door: string; detail: Record<string, string> }>(
      sql`SELECT door, detail FROM production_acts WHERE project_id = ${w.projectId}::uuid`,
    );
    expect(acts.find((a) => a.door === 'testing-profile.write')?.detail.message).toBe(word);
    expect(acts.some((a) => a.door.startsWith('variables') && a.detail.key === 'ORDER_TTL')).toBe(
      true,
    );
  });

  it('refuses a message naming no act, a writer without the role and an unknown message, by name', async () => {
    const lunch = await said(chat.alice, 'trưa nay ăn gì nhỉ?');
    expect(
      refusalCodes((await approve(lunch, { kind: 'database', name: 'production' })).body),
    ).toEqual(['SUPPORT_RULING_MESSAGE_NOT_THE_ACT']);
    const viewer = await said(chat.bob, 'ok cập nhật testing profile prod');
    expect(
      refusalCodes((await approve(viewer, { kind: 'testing-profile', name: 'prod' })).body),
    ).toEqual(['SUPPORT_TIER_APPROVAL_AUTHOR_LACKS_ROLE']);
    expect(
      refusalCodes((await approve('nope', { kind: 'testing-profile', name: 'prod' })).body),
    ).toEqual(['SUPPORT_TIER_APPROVAL_MESSAGE_UNKNOWN']);
    const before = (await decisions(issueId)).length;
    const ruled = await rule(lunch, 'issue.rule_production', 'production');
    expect(refusalCodes(ruled.body), JSON.stringify(ruled.body)).toEqual([
      'SUPPORT_RULING_MESSAGE_NOT_THE_ACT',
    ]);
    expect(await decisions(issueId)).toHaveLength(before);
  });

  it('(1202’s judge) a word recorded as another kind opens nothing of the kind the act takes', async () => {
    const bob = await rows<{ user_id: string }>(sql`
      SELECT user_id FROM assistant_speaker_links WHERE external_id = ${chat.bob.userId}`);
    const bobId = bob[0]?.user_id ?? '';
    await db.execute(sql`
      UPDATE project_members SET role = 'member', grants = ARRAY['env.manage']::text[]
       WHERE project_id = ${w.projectId} AND user_id = ${bobId}`);
    try {
      const word = await said(chat.bob, 'ok, ghi prod2');
      expect(
        refusalCodes((await approve(word, { kind: 'testing-profile', name: 'prod2' })).body),
      ).toEqual(['SUPPORT_TIER_APPROVAL_AUTHOR_LACKS_ROLE']);
      const asVariable = await approve(word, { kind: 'variable', name: 'prod2' });
      expect(asVariable.status, JSON.stringify(asVariable.body)).toBe(201);
      const written = await profile('prod2');
      expect(refusalCodes(written.body), JSON.stringify(written.body)).toEqual([
        'TIER_ACT_EXCEEDS',
      ]);
    } finally {
      await db.execute(sql`
        UPDATE project_members SET role = 'viewer', grants = ARRAY[]::text[]
         WHERE project_id = ${w.projectId} AND user_id = ${bobId}`);
    }
  });

  it('(1202’s judge) a question that mentions production approves nothing there', async () => {
    const asked = await said(chat.alice, 'production có chậm không? is production slow?');
    expect(
      refusalCodes((await approve(asked, { kind: 'environment', name: 'production' })).body),
    ).toEqual(['SUPPORT_TIER_APPROVAL_MESSAGE_IS_A_QUESTION']);
    expect(refusalCodes((await orderTtl('CART_TTL')).body)).toEqual(['TIER_ACT_EXCEEDS']);
  });
});

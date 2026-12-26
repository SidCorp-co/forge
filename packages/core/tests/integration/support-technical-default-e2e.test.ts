import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { raiseLoginFailure } from '../../src/support/login-failed.js';
import { masterReach } from '../../src/support/master-post.js';
import { tellTechnicalNeed } from '../../src/support/master-technical-tell.js';
import { mastersOfVoicedRoom } from '../../src/support/master-voice.js';
import { handOwnerNotice } from '../../src/support/owner-notice.js';
import { projectThreadFor, workingRoomOf } from '../../src/support/project-thread.js';
import { declareSupportRooms } from '../../src/support/rooms.js';
import { roomsOfProject } from '../../src/support/store.js';
import { postTechnical, technicalChannelOf } from '../../src/support/technical-channel.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';

// @direct-test-of packages/core/src/support/technical-channel.ts
// @direct-test-of packages/core/src/support/project-thread.ts
// @direct-test-of packages/core/src/project-config/test-project.ts
// @direct-test-of packages/core/src/project-config/bind-effects.ts
// @direct-test-of packages/core/src/project-config/test-project-bound.ts
// @direct-test-of packages/core/src/project-config/binding-amend.ts
// @direct-test-of packages/core/src/support/thread.ts
// @direct-test-of packages/core/src/support/owner-ask.ts
// @direct-test-of packages/core/src/support/images.ts
// @direct-test-of packages/core/src/support/technical-thread-room.ts
// @direct-test-of packages/core/src/support/asker-read.ts
// @direct-test-of packages/core/src/support/tool.ts
// @direct-test-of packages/core/src/support/login-failed.ts
// @direct-test-of packages/core/src/support/master-technical-tell.ts
// @direct-test-of packages/core/src/support/master-voice.ts
// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/rooms.ts
// @direct-test-of packages/core/src/integrations/rocketchat/support-binding.ts
// ISS-1271 (owner 2026-11-17: Forge-Communicate is SidCorp's default technical channel): a project
// whose document names no technical channel raises in its own thread of the operations room its
// organization shares, opened on its first need as the room's bot and recorded on that room's
// binding, reused after, and opened once though two needs come at once. ISS-1623 (owner 2026-12-06):
// the owner's direct message with the bot is never the channel. A direct message the project names
// where its organization shares the room is refused by name, and so is a project with no thread,
// on every path that raises there; nothing falls back to the direct message.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const BABO = {
  name: 'babo',
  persona: 'You are Babo. You coordinate Forge and delivery for the team.',
  grants: ['read'],
};
const DM = 'D-alice';

const w = new AgentWorld();
/** The operations room the organization shares, bound by a sibling project as forge binds Forge-Communicate. */
let ops = '';
let opsBinding = '';
let slug = '';
let siblingId = '';
let rcConnection = '';
// a 1x1 PNG, as the owner's screenshot
const _PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

beforeAll(async () => {
  await w.openAgent();
  ops = w.stand.rid3;
  [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const [home] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const sibling = await createTestProject(w.ownerId, { orgId: String(home?.org_id) });
  await addProjectMember(sibling.id, w.ownerId, 'owner');
  siblingId = sibling.id;
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: { serverUrl: w.stand.serverUrl, role: BABO },
    secrets: { authToken: w.stand.bot.authToken, userId: w.stand.bot.userId },
    bindings: [
      {
        projectId: sibling.id,
        role: 'service',
        target: { provider: 'rocketchat', rids: [ops], operations: { scope: 'forge' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  const connection = String((rc.body.connection as { id: string }).id);
  const [b] = await rows<{ id: string }>(
    sql`SELECT id FROM integration_bindings WHERE connection_id = ${connection}::uuid`,
  );
  opsBinding = String(b?.id);
  rcConnection = connection;
  await settleOutbox();
  await w.settleWarm();
  await db.execute(
    sql`UPDATE project_config_documents SET document = document - 'technicalChannel', revision = revision + 1 WHERE project_id = ${w.projectId}`,
  );
}, 120_000);

afterAll(() => w.stop());

/** The thread the shared room's binding records for the project now. */
async function recorded(): Promise<string | null> {
  const [row] = await rows<{ thread: string | null }>(sql`
    SELECT config #>> ${`{operations,threads,${ops},${slug}}`}::text[] AS thread
      FROM integration_bindings WHERE id = ${opsBinding}::uuid`);
  return row?.thread ?? null;
}

const topLevel = () => w.stand.linesIn(ops).filter((l) => !l.tmid);

async function raise(text: string) {
  let out: Record<string, unknown> = {};
  const heard = await w.hear(
    () => w.stand.say(w.stand.bob, 'please share the sales mailbox with me'),
    async (_t, act, message) => {
      out = await act({ action: 'technical', thread: message().thread, need: 'permission', text });
    },
  );
  return { out, thread: heard.id };
}

/** The two ways a direct message used to be picked (ISS-1623): the project names one, or no thread is bound. */
const DM_NAMED = 'dm named';
const NO_THREAD = 'no thread';

/** Run `does` with the direct-message path planted, and put the shared room's channel back after. */
async function planted<T>(path: string, does: () => Promise<T>): Promise<T> {
  await db.execute(
    path === DM_NAMED
      ? sql`UPDATE project_config_documents SET document = jsonb_set(document, '{technicalChannel}', '{"kind":"dm"}'::jsonb), revision = revision + 1 WHERE project_id = ${w.projectId}`
      : sql`UPDATE integration_bindings SET active = false WHERE id = ${opsBinding}::uuid`,
  );
  try {
    return await does();
  } finally {
    await db.execute(
      sql`UPDATE project_config_documents SET document = document - 'technicalChannel', revision = revision + 1 WHERE project_id = ${w.projectId}`,
    );
    await db.execute(
      sql`UPDATE integration_bindings SET active = true WHERE id = ${opsBinding}::uuid`,
    );
  }
}

describe("ISS-1271: the organization's shared operations room is the default technical channel", () => {
  it("opens the project's thread there on its first need, records it on the binding, and posts the need in it", async () => {
    expect(await recorded()).toBeNull();
    const dmBefore = w.stand.linesIn(DM).length;
    const { out, thread } = await raise('I need the mailbox share grant for bob');
    expect(out.isError, JSON.stringify(out)).toBe(false);
    expect(out).toMatchObject({ channel: 'thread', rid: ops });
    // one short line at the top level names the project as its people know it, never its slug
    const [header, ...more] = topLevel();
    expect([header?.text, more]).toEqual([`Technical · ${w.projectName}`, []]);
    expect(header?.text).not.toContain(slug);
    expect(await recorded()).toBe(header?.id);
    // the project's own thread names it already: the agent's words alone, no template lead (ISS-1299)
    expect(w.threadLines(ops, String(header?.id)).map((l) => l.text)).toEqual([
      'I need the mailbox share grant for bob',
    ]);
    expect(w.stand.linesIn(DM).length).toBe(dmBefore);
    expect(w.threadLines(w.stand.rid, thread)).toEqual([]);
  });

  it('reuses the recorded thread on a second need', async () => {
    const opened = await recorded();
    const { out } = await raise('and the archive mailbox too');
    expect(out.isError, JSON.stringify(out)).toBe(false);
    expect(topLevel()).toHaveLength(1);
    expect(await recorded()).toBe(opened);
    expect(w.threadLines(ops, String(opened)).map((l) => l.text)).toHaveLength(2);
  });

  it('opens one thread though two needs come at once', async () => {
    await db.execute(
      sql`UPDATE integration_bindings SET config = config #- '{operations,threads}' WHERE id = ${opsBinding}::uuid`,
    );
    const before = topLevel().length;
    const room = (await roomsOfProject(w.projectId)).find((r) => r.rid === w.stand.rid);
    if (!room) throw new Error('the agent room was not declared');
    const [a, b] = await Promise.all([
      postTechnical(room, `${w.projectName} reports: the relay key expires`, '/need'),
      postTechnical(room, `${w.projectName} reports: the queue is backing up`, '/need'),
    ]);
    expect(a.ok && b.ok, JSON.stringify([a, b])).toBe(true);
    if (!a.ok || !b.ok) return;
    const opened = topLevel().slice(before);
    expect(opened).toHaveLength(1);
    expect(a.value.thread).toBe(opened[0]?.id);
    expect(b.value.thread).toBe(opened[0]?.id);
    expect(await recorded()).toBe(opened[0]?.id);
    expect(w.threadLines(ops, String(opened[0]?.id))).toHaveLength(2);
  });

  // ISS-1623 (owner 2026-12-06): the owner's direct message with the bot is never the channel
  it('refuses by name a direct message the project names where its organization shares the room', async () => {
    const dmBefore = w.stand.linesIn(DM).length;
    const opsBefore = w.stand.linesIn(ops).length;
    const out = await planted(DM_NAMED, async () => (await raise('may I restart the worker?')).out);
    expect(code(out), JSON.stringify(out)).toBe('SUPPORT_TECHNICAL_CHANNEL_DM_REFUSED');
    expect(w.stand.linesIn(DM).length).toBe(dmBefore);
    expect(w.stand.linesIn(ops).length).toBe(opsBefore);
  });

  it('refuses by name a project with no thread, never falling back to the owner’s direct message', async () => {
    const dmBefore = w.stand.linesIn(DM).length;
    const out = await planted(NO_THREAD, async () => (await raise('may I flush the cache?')).out);
    expect(code(out), JSON.stringify(out)).toBe('SUPPORT_TECHNICAL_CHANNEL_UNNAMED');
    expect(w.stand.linesIn(DM).length).toBe(dmBefore);
  });
});

describe("ISS-1623: no path raising in the technical channel picks the owner's direct message", () => {
  /** The agent room's session, its last turn ended on the login failure. */
  async function loginFailedRoom() {
    const room = (await roomsOfProject(w.projectId)).find((r) => r.rid === w.stand.rid);
    if (!room?.sessionId) throw new Error('the agent room holds no session');
    await db.execute(sql`
      INSERT INTO agent_session_turns (agent_session_id, turn_index, role, content)
      SELECT ${room.sessionId}::uuid, coalesce(max(turn_index), -1) + 1, 'assistant',
             ${JSON.stringify({ value: { type: 'assistant', message: { content: [{ type: 'text', text: 'Login expired · Please run /login' }] } } })}::jsonb
        FROM agent_session_turns WHERE agent_session_id = ${room.sessionId}::uuid`);
    await db.execute(
      sql`DELETE FROM support_actions WHERE room_id = ${room.id}::uuid AND tool = 'login_failed'`,
    );
    return { room, sessionId: room.sessionId };
  }

  it('login-failed: two turn ends racing on a raise leave one raised row (ISS-2206)', async () => {
    const { room, sessionId } = await loginFailedRoom();
    await Promise.all([raiseLoginFailure(room, sessionId), raiseLoginFailure(room, sessionId)]);
    const [{ n } = { n: 0 }] = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM support_actions
       WHERE room_id = ${room.id}::uuid AND tool = 'login_failed' AND output ->> 'raised' = 'true'`);
    expect(n).toBe(1);
  });

  for (const [path, refused] of [
    [DM_NAMED, 'SUPPORT_TECHNICAL_CHANNEL_DM_REFUSED'],
    [NO_THREAD, 'SUPPORT_TECHNICAL_CHANNEL_UNNAMED'],
  ] as const) {
    it(`login-failed: a room's login failure is recorded not raised (${path}), nothing in the direct message`, async () => {
      const { room, sessionId } = await loginFailedRoom();
      const dmBefore = w.stand.linesIn(DM).length;
      await planted(path, () => raiseLoginFailure(room, sessionId));
      const [raised] = await rows<{
        output: { raised: boolean; code?: string; detail?: string };
      }>(sql`
        SELECT output FROM support_actions WHERE room_id = ${room.id}::uuid AND tool = 'login_failed'`);
      // the record names the refusal that stopped the raise, never a generic code (ISS-2228)
      expect(raised?.output).toMatchObject({ raised: false, code: refused });
      expect(raised?.output.detail ?? '').not.toBe('');
      expect(w.stand.linesIn(DM).length).toBe(dmBefore);
      // a second turn end tries the raise again and records the same failure once
      await planted(path, () => raiseLoginFailure(room, sessionId));
      const [{ n } = { n: 0 }] = await rows<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM support_actions WHERE room_id = ${room.id}::uuid AND tool = 'login_failed'`);
      expect(n).toBe(1);
    });

    it(`owner-notice: a firing no session can take is a refused row naming the cause, once, and handed when a route is back (${path})`, async () => {
      await db.execute(
        sql`DELETE FROM support_actions WHERE project_id = ${w.projectId}::uuid AND tool = 'owner_notice'`,
      );
      const firing = (key: string) => ({
        projectId: w.projectId,
        kind: 'room-notice',
        key,
        lines: ['room: r1', 'what happened: no box runs the room session'],
        ask: 'tell the channel',
      });
      expect(await planted(path, () => handOwnerNotice(firing(`${path}:1`)))).toBe(false);
      expect(await planted(path, () => handOwnerNotice(firing(`${path}:2`)))).toBe(false);
      const refusedRows = await rows<{ output: { code: string; posted: boolean } }>(sql`
        SELECT output FROM support_actions
         WHERE project_id = ${w.projectId}::uuid AND tool = 'owner_notice' AND kind = 'refused'`);
      expect(refusedRows).toHaveLength(1);
      expect(refusedRows[0]?.output).toMatchObject({ posted: false, code: refused });
    });

    it(`master-technical-tell: a master's need is refused by name (${path}), never read as a direct-message channel`, async () => {
      const dmBefore = w.stand.linesIn(DM).length;
      const told = await planted(path, () =>
        tellTechnicalNeed(
          { userId: w.ownerId, projectId: w.projectId },
          { need: 'approval', text: 'may the nightly import move to 02:00?' },
        ),
      );
      expect(told.ok).toBe(false);
      if (told.ok) return;
      expect(told.refusals[0]?.code, JSON.stringify(told)).toBe(refused);
      expect(w.stand.linesIn(DM).length).toBe(dmBefore);
    });
  }
});

describe("ISS-2288: a project's working room, and a room kept to its home", () => {
  const work = () => w.stand.rid4;
  const name = async (channel: unknown, project = w.projectId) => {
    const set = await rows<{ project_id: string }>(
      sql`UPDATE project_config_documents SET document = jsonb_set(document, '{technicalChannel}', ${JSON.stringify(channel)}::jsonb), revision = revision + 1 WHERE project_id = ${project} RETURNING project_id`,
    );
    expect(set, `project ${project} holds a document to name its working room in`).toHaveLength(1);
  };
  const unname = (project = w.projectId) =>
    db.execute(
      sql`UPDATE project_config_documents SET document = document - 'technicalChannel', revision = revision + 1 WHERE project_id = ${project}`,
    );

  beforeAll(async () => {
    await db.execute(sql`UPDATE integration_bindings SET config = jsonb_set(jsonb_set(config,
      '{rids}', ${JSON.stringify([work(), ops, w.stand.rid2])}::jsonb),
      '{operations}', config->'operations' || ${JSON.stringify({ rids: [work(), ops], rooms: { [work()]: { scope: 'project' } } })}::jsonb)
      || ${JSON.stringify({ masterVoice: { projects: [slug] } })}::jsonb
      WHERE id = ${opsBinding}::uuid`);
    await db.execute(
      sql`UPDATE support_rooms SET created_at = created_at + interval '1 hour' WHERE rid = ${ops}`,
    );
    await declareSupportRooms(siblingId);
    await db.execute(sql`INSERT INTO project_config_documents (project_id, revision, document, updated_by)
      SELECT ${siblingId}::uuid, 1, document - 'technicalChannel', updated_by FROM project_config_documents
       WHERE project_id = ${w.projectId}::uuid ON CONFLICT (project_id) DO NOTHING`);
  });

  it("keeps a room the binding scopes to its home out of every other project's reach", async () => {
    const rooms = await roomsOfProject(siblingId);
    const kept = rooms.find((r) => r.rid === work());
    const shared = rooms.find((r) => r.rid === ops);
    expect([kept?.scope, shared?.scope]).toEqual(['project', 'forge']);
    expect(rooms.find((r) => r.rid === w.stand.rid2)?.kind).toBe('support');
    expect([kept?.kind, shared?.kind]).toEqual(['operations', 'operations']);
    if (!kept || !shared) return;
    const terms = { projects: [slug] };
    expect(await mastersOfVoicedRoom(kept, terms)).toEqual([siblingId]);
    expect(new Set(await mastersOfVoicedRoom(shared, terms))).toEqual(
      new Set([siblingId, w.projectId]),
    );
    const postable = (await masterReach(w.projectId, undefined)).rooms.map((p) => p.room.rid);
    expect(postable).toContain(ops);
    expect(postable).not.toContain(work());
    expect((await workingRoomOf(w.projectId))?.rid).toBe(ops);
  });

  it('posts a need in the working room the project names, in its own thread there', async () => {
    await name({ kind: 'thread', rid: work() });
    try {
      const room = (await roomsOfProject(w.projectId)).find((r) => r.rid === w.stand.rid);
      if (!room) throw new Error('the agent room was not declared');
      expect((await workingRoomOf(w.projectId))?.rid).toBe(work());
      const opsBefore = w.stand.linesIn(ops).length;
      const out = await postTechnical(
        room,
        `${w.projectName} reports: the backup is late`,
        '/need',
      );
      expect(out.ok, JSON.stringify(out)).toBe(true);
      if (!out.ok) return;
      expect(out.value.rid).toBe(work());
      expect(w.threadLines(work(), String(out.value.thread)).map((l) => l.text)).toEqual([
        `${w.projectName} reports: the backup is late`,
      ]);
      expect(w.stand.linesIn(ops).length).toBe(opsBefore);
    } finally {
      await unname();
    }
  });

  it("follows each project's own named working room, the binding's home as much as another project", async () => {
    await name({ kind: 'thread', rid: work() });
    await name({ kind: 'thread', rid: ops }, siblingId);
    try {
      expect((await workingRoomOf(w.projectId))?.rid).toBe(work());
      expect((await workingRoomOf(siblingId))?.rid).toBe(ops);
      await name({ kind: 'thread', rid: work() }, siblingId);
      expect((await workingRoomOf(siblingId))?.rid).toBe(work());
    } finally {
      await unname();
      await unname(siblingId);
    }
  });

  it('refuses by name a working room no binding holds, never sending to the shared room instead', async () => {
    await name({ kind: 'thread', rid: 'GRPnobody' });
    try {
      expect(await workingRoomOf(w.projectId)).toBeNull();
      const out = await technicalChannelOf(w.projectId);
      expect(out.ok).toBe(false);
      if (out.ok) return;
      expect(out.refusals[0]?.code).toBe('SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE');
      expect(out.refusals[0]?.detail).toContain('GRPnobody');
    } finally {
      await unname();
    }
  });
});

describe('ISS-2111 c19: a test project is never bound to a room people read', () => {
  let scratch = '';
  beforeAll(async () => {
    const [home] = await rows<{ org_id: string }>(
      sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
    );
    const made = await createTestProject(w.ownerId, { orgId: String(home?.org_id) });
    await addProjectMember(made.id, w.ownerId, 'owner');
    scratch = made.id;
    await db.execute(sql`
      INSERT INTO project_config_documents (project_id, revision, document, updated_by)
      SELECT ${scratch}::uuid, 1,
             jsonb_set(document, '{project}', jsonb_build_object('id', p.id::text, 'slug', p.slug, 'name', p.name))
               || '{"testProject": true}'::jsonb,
             ${w.ownerId}::uuid
        FROM project_config_documents, projects p
       WHERE project_id = ${w.projectId}::uuid AND p.id = ${scratch}::uuid`);
  });

  it('opens no thread for it in the shared operations room, refused by name, and posts nothing', async () => {
    const shared = await workingRoomOf(scratch);
    if (!shared) throw new Error('the shared operations room was not found for the test project');
    const before = topLevel().length;
    const at = await projectThreadFor(shared, scratch);
    expect(at).toMatchObject({ ok: false });
    expect(at.ok ? '' : at.why).toContain('TEST_PROJECT_ROOM');
    expect(topLevel().length).toBe(before);
  });

  it('refuses binding a chat room to it by name, and binds nothing', async () => {
    const bound = await api(
      w.owner,
      'POST',
      `/api/integration-connections/${rcConnection}/bindings`,
      {
        bindings: [
          {
            projectId: scratch,
            role: 'service',
            target: { provider: 'rocketchat', rids: [w.stand.rid2], support: { readers: 'users' } },
          },
        ],
      },
    );
    expect(JSON.stringify(bound.body)).toContain('TEST_PROJECT_ROOM');
    expect(bound.status).toBeGreaterThanOrEqual(400);
    const [n] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM integration_bindings WHERE project_id = ${scratch}::uuid`,
    );
    expect(n?.n).toBe(0);
  });

  it('refuses declaring a project bound to a chat room a test project, and takes the same write without it', async () => {
    const write = async (projectId: string, testProject: boolean) => {
      const read = await api(w.owner, 'GET', `/api/projects/${projectId}/config`);
      const held = read.body as { revision: number; document: Record<string, unknown> };
      return api(w.owner, 'PUT', `/api/projects/${projectId}/config`, {
        baseRevision: held.revision,
        document: { ...held.document, testProject },
      });
    };
    const bound = await write(w.projectId, true);
    expect(bound.status, JSON.stringify(bound.body)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(bound.body)).toContain('TEST_PROJECT_ROOM');
    expect(JSON.stringify(bound.body)).toContain('/testProject');
    const free = await write(w.projectId, false);
    expect(free.status, JSON.stringify(free.body)).toBe(200);
  });

  it('still opens the real project its thread there', async () => {
    const shared = await workingRoomOf(w.projectId);
    if (!shared) throw new Error('the shared operations room was not found');
    expect((await projectThreadFor(shared, w.projectId)).ok).toBe(true);
  });
});

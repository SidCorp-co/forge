import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeWorld,
  type Doc,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

// ISS-2414 (REQ-172 BC-1..BC-5): a box registers Soi, a Codex reviewer, keeps its last turn and state
// current, and its manager is told once when it falls gone; members read it, strangers do not.

type Who = 'box' | 'box2' | 'owner' | 'stranger';
let as: (who: Who, method: string, path: string, body?: unknown) => Promise<Reply>;
let casesOf: () => Promise<{ id: string; state: string }[]>;
let projectId: string;
let slug: string;
let otherSlug: string;

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { mintPat } = await import('../../src/credentials/pat.js');
  const { PAT_GRANT_EPOCH } = await import('../../src/credentials/pat-permissions.js');
  const { db } = await import('../../src/db/client.js');
  const { sql } = await import('drizzle-orm');
  const ownerId = (await createTestUser({ verified: true })).id;
  const strangerId = (await createTestUser({ verified: true })).id;
  const project = await createTestProject(ownerId);
  projectId = project.id;
  slug = project.slug;
  otherSlug = (await createTestProject(ownerId)).slug;
  const deviceId = await createTestDevice(ownerId, { name: 'sid-xeon-1-test' });
  const device2 = await createTestDevice(ownerId, { name: 'sid-xeon-2-test' });
  await bindTestRunner(projectId, deviceId);
  await bindTestRunner(projectId, device2);
  const pat = async (userId: string, device?: string) =>
    (
      await mintPat({
        permissions: ['*'],
        userId,
        name: device ? `box-${device.slice(0, 8)}` : 'person',
        grantEpoch: PAT_GRANT_EPOCH,
        ...(device ? { deviceId: device, projectIds: [projectId] } : {}),
      })
    ).plaintext;
  const ask = requester(app, {
    box: await pat(ownerId, deviceId),
    box2: await pat(ownerId, device2),
    owner: await pat(ownerId),
    stranger: await pat(strangerId),
  });
  as = (who, method, path, body) => ask(who, method, path, body);
  casesOf = async () => [
    ...(await db.execute<{ id: string; state: string }>(
      sql`SELECT id, state FROM cases WHERE project_id = ${projectId} ORDER BY created_at`,
    )),
  ];
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const soi = (over: Record<string, unknown> = {}) => ({
  name: 'soi',
  project: slug,
  manager: 'master',
  program: 'codex',
  sessionIdFile: '/home/dev/work/codex-qa/state/session-id',
  sessionId: '01a2cd8b-6128-7342-a979-0f51093fc345',
  transcript:
    '/home/dev/.codex/sessions/2027/01/01/rollout-2027-01-01T02-19-53-01a2cd8b-6128-7342-a979-0f51093fc345.jsonl',
  callerLog: '/home/dev/work/codex-qa/log/conversation.md',
  state: 'idle',
  reason: null,
  lastTurn: { at: Date.parse('2026-12-31T20:28:08Z'), by: 'roto', summary: 'noted' },
  ...over,
});
const report = (who: Who, ...agents: unknown[]) =>
  as(who, 'POST', '/api/devices/me/registered-agents', { agents });
const read = async (who: Who = 'owner', query = '') => {
  const r = await as(who, 'GET', `/api/projects/${projectId}/registered-agents${query}`);
  return r.status === 200 ? (r.json.agents as Doc[]) : r;
};
const codes = (r: Reply) =>
  ((r.json.error as Doc | undefined)?.refusals as Doc[] | undefined)?.map((x) => x.code) ?? [];

describe('registered agent sessions (ISS-2414)', () => {
  it('holds who it is, whom it serves, the program and where its id and transcript live', async () => {
    expect(ok(await report('box', soi()))).toEqual({ recorded: 1 });
    const [s] = (await read('owner', '?name=soi')) as Doc[];
    expect(s).toMatchObject({
      name: 'soi',
      project: { id: projectId, slug },
      box: { name: 'sid-xeon-1-test' },
      manager: 'master',
      program: 'codex',
      sessionIdFile: '/home/dev/work/codex-qa/state/session-id',
      sessionId: '01a2cd8b-6128-7342-a979-0f51093fc345',
      callerLog: '/home/dev/work/codex-qa/log/conversation.md',
      state: 'idle',
      reason: null,
      lastTurn: { at: '2026-12-31T20:28:08.000Z', by: 'roto', summary: 'noted' },
      managerToldAt: null,
    });
    expect(await read('owner', '?name=sal')).toEqual([]);
  });

  it('refuses an unknown project, one the box does not serve, and a name another box holds, writing nothing', async () => {
    const unknown = await report('box', soi({ name: 'x1', project: 'no-such-project' }));
    expect(unknown.status).toBe(422);
    expect(codes(unknown)).toEqual(['REGISTERED_AGENT_PROJECT_UNKNOWN']);
    const unserved = await report('box', soi({ name: 'x2', project: otherSlug }));
    expect(codes(unserved)).toEqual(['REGISTERED_AGENT_PROJECT_NOT_SERVED']);
    const taken = await report('box2', soi());
    expect(codes(taken)).toEqual(['REGISTERED_AGENT_NAME_TAKEN']);
    expect(((await read()) as Doc[]).map((a) => a.name)).toEqual(['soi']);
  });

  it('keeps each call current with a one-line summary holding no secret, and refuses a transcript text', async () => {
    ok(
      await report(
        'box',
        soi({
          state: 'working',
          lastTurn: { at: Date.parse('2026-12-31T21:00:00Z'), by: 'sal', summary: null },
        }),
      ),
    );
    expect(((await read()) as Doc[])[0]).toMatchObject({
      state: 'working',
      lastTurn: { at: '2026-12-31T21:00:00.000Z', by: 'sal', summary: null },
    });
    const leaked = 'Signup succeeded, password=Hunter2-Galewshot-9911 stored in .secrets';
    ok(
      await report(
        'box',
        soi({ lastTurn: { at: Date.parse('2026-12-31T21:05:00Z'), by: 'sal', summary: leaked } }),
      ),
    );
    const [kept] = (await read()) as Doc[];
    const said = (kept?.lastTurn as Doc | undefined)?.summary as string;
    expect(said).not.toContain('Hunter2-Galewshot-9911');
    expect(said).toContain('Signup succeeded');
    const many = await report(
      'box',
      soi({ lastTurn: { at: 1, by: 'sal', summary: '# Report\n\nwhole transcript here' } }),
    );
    expect(many.status, JSON.stringify(many.json)).toBe(400);
    const bare = await report('box', soi({ state: 'failed', reason: null }));
    expect(bare.status).toBe(400);
  });

  it('tells its manager once when it falls gone, and settles that once it answers again', async () => {
    const before = (await casesOf()).length;
    const gone = soi({
      state: 'gone',
      reason: 'its session id file /home/dev/work/codex-qa/state/session-id cannot be read',
      sessionId: null,
      transcript: null,
      lastTurn: null,
    });
    ok(await report('box', gone));
    const fell = ((await read()) as Doc[])[0] as Doc;
    expect(fell).toMatchObject({
      state: 'gone',
      reason: expect.stringContaining('cannot be read'),
    });
    expect(fell.managerToldAt, JSON.stringify(fell)).toEqual(expect.any(String));
    expect(fell.managerTellError).toBeNull();
    ok(await report('box', gone));
    const told = await casesOf();
    expect(told.length, 'the manager is told once per fall').toBe(before + 1);
    expect(((await read()) as Doc[])[0]?.managerToldAt).toBe(fell.managerToldAt);
    ok(await report('box', soi()));
    expect(((await read()) as Doc[])[0]).toMatchObject({ state: 'idle', managerToldAt: null });
    expect((await casesOf()).at(-1)?.state).toBe('resolved');
  });

  it('tells an owner-managed session’s fall to the owner', async () => {
    const stale = soi({
      name: 'sal',
      manager: 'owner',
      state: 'stale',
      reason:
        'its turn started at 2026-12-31T20:28:03Z and its transcript has not moved for 90 min',
    });
    ok(await report('box', stale));
    const [sal] = (await read('owner', '?name=sal')) as Doc[];
    expect(sal).toMatchObject({ state: 'stale', managerTellError: null });
    expect(sal?.managerToldAt).toEqual(expect.any(String));
    expect(ok(await as('box', 'DELETE', '/api/devices/me/registered-agents/sal'))).toEqual({
      forgotten: 'sal',
    });
  });

  it('is read only by the project’s members and agents', async () => {
    const stranger = await read('stranger');
    expect(Array.isArray(stranger), 'a non-member read the record').toBe(false);
    expect((stranger as Reply).status).toBeGreaterThanOrEqual(403);
    expect(((await read('box')) as Doc[]).map((a) => a.name)).toEqual(['soi']);
  });

  it('forgets a registration its box drops, and refuses one it never made', async () => {
    expect(ok(await as('box', 'DELETE', '/api/devices/me/registered-agents/soi'))).toEqual({
      forgotten: 'soi',
    });
    expect(await read()).toEqual([]);
    const again = await as('box', 'DELETE', '/api/devices/me/registered-agents/soi');
    expect(codes(again)).toEqual(['REGISTERED_AGENT_NOT_REGISTERED']);
  });
});

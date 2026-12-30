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
import { createTestDevice, createTestProject, createTestUser } from '../helpers/factories.js';

// ISS-2384 criteria 5 and 6: core holds each session a box watches and did not start, serves it with
// its box, folder, role, state, last activity and the exact attach command, reads a pane that exited
// as gone, and drops a released one off the list reading released, not gone.

let as: (
  who: 'box' | 'owner' | 'stranger',
  method: string,
  path: string,
  body?: unknown,
) => Promise<Reply>;
let rowOf: (name: string) => Promise<{ state: string; released_at: Date | null } | undefined>;
const BOX = 'sid-xeon-1-test';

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
  const projectId = (await createTestProject(ownerId)).id;
  const deviceId = await createTestDevice(ownerId, { name: BOX });
  const pat = async (userId: string, device?: string) =>
    (
      await mintPat({
        permissions: ['*'],
        userId,
        name: device ? 'box' : 'person',
        grantEpoch: PAT_GRANT_EPOCH,
        ...(device ? { deviceId: device, projectIds: [projectId] } : {}),
      })
    ).plaintext;
  const tokens = {
    box: await pat(ownerId, deviceId),
    owner: await pat(ownerId),
    stranger: await pat(strangerId),
  };
  const ask = requester(app, tokens);
  as = (who, method, path, body) => ask(who, method, path, body);
  rowOf = async (name) =>
    [
      ...(await db.execute<{ state: string; released_at: Date | null }>(
        sql`SELECT state, released_at FROM adopted_sessions WHERE device_id = ${deviceId} AND name = ${name}`,
      )),
    ][0];
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const session = (over: Record<string, unknown> = {}) => ({
  name: 'roto',
  folder: '/home/dev/forge/projects/forge-core',
  role: 'ops',
  socket: 'roto',
  target: 'roto-crm',
  attachCommand: 'tmux -L roto attach -t roto-crm',
  state: 'waiting_prompt',
  dialog: null,
  pane: { doing: 'idle', lastEventAgoMs: 5000, turnBeganAgoMs: 60000, writtenAgoMs: null },
  lastActivityAgoMs: 5000,
  ...over,
});

const report = (...sessions: unknown[]) =>
  as('box', 'POST', '/api/devices/me/adopted-sessions', { sessions });
const listed = async (who: 'box' | 'owner' | 'stranger' = 'owner'): Promise<Doc[]> => {
  const path = who === 'box' ? '/api/devices/me/adopted-sessions' : '/api/me/adopted-sessions';
  return ok(await as(who, 'GET', path)).sessions as Doc[];
};

describe('adopted sessions (ISS-2384)', () => {
  it('serves each session with its box, folder, role, state, last activity and attach command', async () => {
    ok(await report(session()));
    const [s] = await listed();
    expect(s).toMatchObject({
      name: 'roto',
      box: { name: BOX },
      folder: '/home/dev/forge/projects/forge-core',
      role: 'ops',
      state: 'waiting_prompt',
      dialog: null,
      attachCommand: 'tmux -L roto attach -t roto-crm',
      goneAt: null,
    });
    const ago = Date.now() - Date.parse(s?.lastActivityAt as string);
    expect(ago).toBeGreaterThanOrEqual(4000);
    expect(ago).toBeLessThan(60_000);
    expect(await listed('box')).toHaveLength(1);
    expect(await listed('stranger'), 'another owner read this box’s sessions').toEqual([]);
  });

  it('names the dialog while stuck, refuses a stuck report naming none, and clears it after', async () => {
    const dialog = {
      text: 'permission prompt (Bash command): Do you want to proceed?',
      source: 'pane',
    };
    ok(await report(session({ state: 'stuck', dialog })));
    expect((await listed())[0]).toMatchObject({ state: 'stuck', dialog });
    const bare = await report(session({ state: 'stuck', dialog: null }));
    expect(bare.status, JSON.stringify(bare.json)).toBe(400);
    const named = await report(session({ state: 'alive', dialog }));
    expect(named.status, JSON.stringify(named.json)).toBe(400);
    ok(await report(session({ state: 'waiting_prompt' })));
    expect((await listed())[0]).toMatchObject({ state: 'waiting_prompt', dialog: null });
  });

  it('reads a pane that exited as gone, dated from the first report', async () => {
    ok(await report(session({ state: 'gone', pane: null, lastActivityAgoMs: null })));
    const first = (await listed())[0];
    expect(first?.state).toBe('gone');
    expect(first?.goneAt).toEqual(expect.any(String));
    ok(await report(session({ state: 'gone', pane: null, lastActivityAgoMs: null })));
    expect((await listed())[0]?.goneAt).toBe(first?.goneAt);
  });

  it('drops a released session off the list reading released, not gone, and takes it back on re-adoption', async () => {
    const answer = ok(await report(session({ state: 'released', pane: null })));
    expect(answer).toEqual({ recorded: 1, released: ['roto'] });
    expect(await listed()).toEqual([]);
    const row = await rowOf('roto');
    expect(row?.state).toBe('released');
    expect(row?.released_at).not.toBeNull();
    ok(await report(session({ state: 'alive' })));
    expect((await listed())[0]).toMatchObject({ name: 'roto', state: 'alive', goneAt: null });
  });
});

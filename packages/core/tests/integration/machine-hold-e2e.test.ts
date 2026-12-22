/**
 * ISS-1995 (REQ-137 BC-8): one machine hold per runner box names its holder, reason and end time;
 * another project on the same box reads it, and an expired hold frees itself on the read.
 *
 * @direct-test-of packages/core/src/devices/machine-hold.ts
 * @direct-test-of packages/core/src/devices/machine-hold-routes.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';

const w = { a: '', b: '', device: '', tokenA: '', tokenB: '', viewer: '' };
const HOUR = 60 * 60_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  const owner = (await createTestUser({ verified: true })).id;
  w.a = (await createTestProject(owner)).id;
  w.b = (await createTestProject(owner)).id;
  await addProjectMember(w.a, owner, 'admin');
  await addProjectMember(w.b, owner, 'admin');
  const viewer = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.a, viewer, 'viewer');
  w.device = await createTestDevice(owner);
  await bindTestRunner(w.a, w.device);
  await bindTestRunner(w.b, w.device);
  w.tokenA = await userToken(owner);
  w.tokenB = w.tokenA;
  w.viewer = await userToken(viewer);
});

const place = (project: string, body: Record<string, unknown>, token = w.tokenA) =>
  api(token, 'PUT', `/api/projects/${project}/machine-holds`, body);
const read = (project: string) => api(w.tokenB, 'GET', `/api/projects/${project}/machine-holds`);

describe('machine hold', () => {
  it('names holder, reason and end time to another project on the box', async () => {
    const res = await place(w.a, { deviceId: w.device, reason: 'release build', until: at(HOUR) });
    expect(res.status).toBe(200);
    const seen = (await read(w.b)).body.holds as Array<Record<string, any>>;
    expect(seen).toHaveLength(1);
    expect(seen[0]?.reason).toBe('release build');
    expect(seen[0]?.holder.projectId).toBe(w.a);
    expect(typeof seen[0]?.until).toBe('string');
  });

  it('frees itself on the read once its end time passed, and deletes the row', async () => {
    await place(w.a, { deviceId: w.device, reason: 'short', until: at(HOUR) });
    await db.execute(
      sql`UPDATE machine_holds SET until = now() - interval '1 minute' WHERE device_id = ${w.device}`,
    );
    expect((await read(w.b)).body.holds).toEqual([]);
    expect(await rows(sql`SELECT 1 FROM machine_holds`)).toHaveLength(0);
    // and the box can be held by the other project at once
    expect((await place(w.b, { deviceId: w.device, reason: 'mine', until: at(HOUR) })).status).toBe(
      200,
    );
  });

  it('refuses another project placing or releasing a live hold, naming the holder', async () => {
    await place(w.a, { deviceId: w.device, reason: 'build', until: at(HOUR) });
    const placed = await place(w.b, { deviceId: w.device, reason: 'mine', until: at(HOUR) });
    expect(placed.status).toBe(409);
    expect(JSON.stringify(placed.body)).toContain('MACHINE_HOLD_HELD');
    const released = await api(w.tokenA, 'DELETE', `/api/projects/${w.b}/machine-holds/${w.device}`);
    expect(released.status).toBe(409);
    const own = await api(w.tokenA, 'DELETE', `/api/projects/${w.a}/machine-holds/${w.device}`);
    expect(own.body.released).toBe(true);
    expect((await read(w.b)).body.holds).toEqual([]);
  });

  it('refuses a past end time, a missing reason, an unbound box and a viewer', async () => {
    expect((await place(w.a, { deviceId: w.device, reason: 'x', until: at(-HOUR) })).status).toBe(
      400,
    );
    expect((await place(w.a, { deviceId: w.device, until: at(HOUR) })).status).toBe(400);
    const other = await createTestDevice((await createTestUser({ verified: true })).id);
    expect((await place(w.a, { deviceId: other, reason: 'x', until: at(HOUR) })).status).toBe(403);
    expect(
      (await place(w.a, { deviceId: w.device, reason: 'x', until: at(HOUR) }, w.viewer)).status,
    ).toBe(403);
  });
});

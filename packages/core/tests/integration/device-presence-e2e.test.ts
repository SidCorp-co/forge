// @direct-test-of packages/core/src/device-presence-sweep.ts
// ISS-2284: a device silent past the debounce, then back, is told once per change; a flap is told nothing.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { PRESENCE_DEBOUNCE_MINUTES, sweepDevicePresence } from '../../src/device-presence-sweep.js';
import { runDeviceStaleSweep } from '../../src/devices/index.js';
import { recordHeartbeat } from '../../src/devices/service.js';
import { declareOutboxQueues } from '../../src/outbox/index.js';
import { startBoss, stopBoss } from '../../src/queue/boss.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

type Notice = { projectId: string; key?: string; lines: readonly string[] };
function door() {
  const handed: Notice[] = [];
  const keys = new Set<string>();
  const tell = async (n: Notice) => {
    handed.push(n);
    if (keys.has(n.key ?? '')) return false;
    keys.add(n.key ?? '');
    return true;
  };
  return { handed, tell };
}

const minutes = (n: number) => new Date(Date.now() + n * 60_000);

async function silentDevice(): Promise<{ deviceId: string; projectId: string }> {
  const owner = await createTestUser();
  const projectId = (await createTestProject(owner.id)).id;
  const deviceId = await createTestDevice(owner.id, { name: `worker-${owner.id.slice(0, 6)}` });
  await bindTestRunner(projectId, deviceId);
  await db.execute(
    sql`UPDATE devices SET last_seen_at = now() - interval '20 minutes' WHERE id = ${deviceId}`,
  );
  await runDeviceStaleSweep();
  return { deviceId, projectId };
}

const mine = (handed: Notice[], deviceId: string) =>
  handed.filter((n) => n.key?.startsWith(`device-presence:${deviceId}:`));

describe('ISS-2284: device presence notice', () => {
  beforeAll(async () => {
    await startBoss();
    await declareOutboxQueues();
  });
  afterAll(stopBoss);

  it('a device silent past the debounce raises one offline notice to its project, never a repeat', async () => {
    const { deviceId, projectId } = await silentDevice();
    const d = door();
    await sweepDevicePresence(minutes(PRESENCE_DEBOUNCE_MINUTES - 1), d.tell);
    expect(mine(d.handed, deviceId)).toHaveLength(0);

    const first = await sweepDevicePresence(minutes(PRESENCE_DEBOUNCE_MINUTES + 1), d.tell);
    const again = await sweepDevicePresence(minutes(PRESENCE_DEBOUNCE_MINUTES + 5), d.tell);
    const told = mine(d.handed, deviceId);
    expect(told).toHaveLength(2);
    expect(told[0]?.key).toBe(told[1]?.key);
    expect(told[0]?.key).toMatch(/:offline:/);
    expect(told[0]?.projectId).toBe(projectId);
    expect(told[0]?.lines[0]).toMatch(
      /^Device worker-\w+ is offline: no heartbeat since .+ \(3\d min\)\.$/,
    );
    expect(first.told).toBeGreaterThanOrEqual(1);
    expect(again.told).toBe(0);
  });

  it('a device back after a long silence raises one back notice; a flap raises none', async () => {
    const { deviceId } = await silentDevice();
    await recordHeartbeat(deviceId, { lastSeenAt: new Date() }, undefined);
    const flap = door();
    await sweepDevicePresence(minutes(PRESENCE_DEBOUNCE_MINUTES + 1), flap.tell);
    expect(mine(flap.handed, deviceId)).toHaveLength(0);

    await db.execute(sql`
      UPDATE kernel_transitions SET created_at = created_at - interval '40 minutes'
       WHERE entity = 'device' AND entity_id = ${deviceId} AND to_status = 'offline'`);
    const d = door();
    await sweepDevicePresence(new Date(), d.tell);
    await sweepDevicePresence(minutes(3), d.tell);
    const told = mine(d.handed, deviceId);
    expect(told.map((n) => n.key?.split(':')[2])).toEqual(['back', 'back']);
    expect(told[0]?.lines[0]).toMatch(/is back online at .+, after 4\d min offline\.$/);
  });

  it('a deploy tells a return 5 min old and stays quiet on one 2 h old, still recorded', async () => {
    const shift = async (deviceId: string, offMin: number, backMin: number) => {
      await recordHeartbeat(deviceId, { lastSeenAt: new Date() }, undefined);
      await db.execute(sql`
        UPDATE kernel_transitions
           SET created_at = now() - make_interval(mins => CASE WHEN to_status = 'offline'
                 THEN ${offMin}::int ELSE ${backMin}::int END)
         WHERE entity = 'device' AND entity_id = ${deviceId}`);
    };
    const old = await silentDevice();
    const fresh = await silentDevice();
    await shift(old.deviceId, 180, 120);
    await shift(fresh.deviceId, 40, 5);
    const d = door();
    await sweepDevicePresence(new Date(), d.tell);
    expect(mine(d.handed, old.deviceId)).toHaveLength(0);
    expect(mine(d.handed, fresh.deviceId).map((n) => n.key?.split(':')[2])).toEqual(['back']);
    const recorded = (await db.execute(sql`
      SELECT count(*)::int AS n FROM kernel_transitions
       WHERE entity = 'device' AND entity_id = ${old.deviceId} AND to_status = 'online'`)) as unknown as Array<{
      n: number;
    }>;
    expect([...recorded][0]?.n).toBeGreaterThanOrEqual(1);
    const late = door();
    await sweepDevicePresence(new Date(), late.tell, minutes(-150));
    expect(mine(late.handed, old.deviceId).map((n) => n.key?.split(':')[2])).toEqual(['back']);
  });
});

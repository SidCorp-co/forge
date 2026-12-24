/**
 * ISS-2234 criterion 5: a box that stopped placing a master after its bound says so on its heartbeat
 * (`masterPlacements.stopped`), and core opens a `placement_stopped` master failure for it, tells the
 * owner once as it tells a dead pane, and clears it when a later beat no longer names the project. A
 * report core cannot read is refused by name in the beat's answer, and opens nothing.
 *
 * Planted: a box bound to the world's project reporting a stop after six `ArgumentListTooLong`
 * starts; the same box naming a project it is not bound to; a malformed entry.
 *
 * @direct-test-of packages/core/src/devices/placement-report.ts
 * @direct-test-of packages/core/src/devices/master-failures.ts
 * @direct-test-of packages/core/src/devices/routes.ts
 */

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { tellStandingMasterFailures } from '../../src/devices/index.js';
import { api } from '../helpers/api.js';
import { bindTestRunner, createTestDevice, createTestProject, rows } from '../helpers/factories.js';
import { seedLandedWorld, world } from '../helpers/landed-world.js';

const stopped = (projectId: string, over: Record<string, unknown> = {}) => ({
  projectId,
  slug: 'sid-growth',
  name: 'forge-master-sid-growth',
  attempts: 6,
  errorKind: 'ArgumentListTooLong',
  at: 1_800_000_000,
  detail: '`claude --bg` could not be run: Argument list too long (os error 7)',
  ...over,
});

async function boxToken(): Promise<{ deviceId: string; token: string }> {
  const deviceId = await createTestDevice(world.ownerId);
  await bindTestRunner(world.projectId, deviceId);
  const token = (
    await mintPat({
      permissions: ['*'],
      userId: world.ownerId,
      name: `box-${deviceId.slice(0, 8)}`,
      deviceId,
      projectIds: [world.projectId],
    })
  ).plaintext;
  return { deviceId, token };
}

const failures = (projectId: string) =>
  rows<{ kind: string; detail: string; told_at: string | null; cleared_at: string | null }>(
    sql`SELECT kind, detail, told_at, cleared_at FROM master_failures
         WHERE project_id = ${projectId}::uuid ORDER BY detected_at`,
  );

const openNotices = async (projectId: string) =>
  rows<{ title: string; body: string | null }>(
    sql`SELECT title, body FROM notifications
         WHERE project_id = ${projectId}::uuid AND type = 'pipeline_wedge'
           AND resolution_key LIKE 'wedge:master-failure:%' AND resolved_at IS NULL`,
  );

describe('ISS-2234: a stop-after-bound on the heartbeat is a master failure of its own kind', () => {
  it('opens placement_stopped naming the error kind, tells the owner once, and an empty report clears it', async () => {
    await seedLandedWorld();
    const { token } = await boxToken();
    const beat = (body: Record<string, unknown>) =>
      api(token, 'POST', '/api/devices/heartbeat', body);

    const res = await beat({ masterPlacements: { stopped: [stopped(world.projectId)] } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.masterPlacements).toEqual({ accepted: true });

    const [row] = await failures(world.projectId);
    expect(row?.kind).toBe('placement_stopped');
    expect(row?.detail).toContain('ArgumentListTooLong');
    expect(row?.detail).toContain('6');
    expect(row?.cleared_at).toBeNull();

    // the same report again changes nothing: one row, told once
    await beat({ masterPlacements: { stopped: [stopped(world.projectId)] } });
    expect(await failures(world.projectId)).toHaveLength(1);
    expect(await tellStandingMasterFailures(new Date())).toBe(1);
    expect(await tellStandingMasterFailures(new Date())).toBe(0);
    const [notice] = await openNotices(world.projectId);
    expect(notice?.title).toContain('could not be started');
    expect(`${notice?.body}`).toContain('ArgumentListTooLong');

    // a beat that says nothing about placements changes nothing
    await beat({});
    expect((await failures(world.projectId))[0]?.cleared_at).toBeNull();

    // a placement succeeded: the box's whole picture is empty, and the failure ends with its notice
    expect((await beat({ masterPlacements: { stopped: [] } })).status).toBe(200);
    expect((await failures(world.projectId))[0]?.cleared_at).not.toBeNull();
    expect(await openNotices(world.projectId)).toEqual([]);
  });

  it.each([
    [
      'an entry with no error kind',
      { stopped: [stopped('P', { errorKind: undefined })] },
      'masterPlacements.stopped.0.errorKind',
    ],
    [
      'attempts that are not a count',
      { stopped: [stopped('P', { attempts: 0 })] },
      'masterPlacements.stopped.0.attempts',
    ],
    ['a field core does not know', { stopped: [], extra: 1 }, 'masterPlacements'],
    ['not an object', 'stopped', 'masterPlacements'],
  ])('%s is refused by name and opens nothing', async (_, sent, at) => {
    await seedLandedWorld();
    const { token } = await boxToken();
    const body = JSON.parse(
      JSON.stringify(sent).replaceAll('"P"', JSON.stringify(world.projectId)),
    );
    const res = await api(token, 'POST', '/api/devices/heartbeat', { masterPlacements: body });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const ack = res.body.masterPlacements as { accepted: boolean; reason: string };
    expect(ack.accepted).toBe(false);
    expect(ack.reason.startsWith(`${at}:`)).toBe(true);
    expect(await failures(world.projectId)).toEqual([]);
  });

  it('refuses a project the box is not bound to, naming it, and opens nothing', async () => {
    await seedLandedWorld();
    const { token } = await boxToken();
    const other = (await createTestProject(world.ownerId)).id;
    const res = await api(token, 'POST', '/api/devices/heartbeat', {
      masterPlacements: { stopped: [stopped(other)] },
    });
    const ack = res.body.masterPlacements as { accepted: boolean; reason: string };
    expect(ack.accepted).toBe(false);
    expect(ack.reason).toMatch(/^masterPlacements\.stopped\.0\.projectId: .*not bound/);
    expect(await failures(other)).toEqual([]);
  });
});

// @direct-test-of packages/core/src/devices/master-outage.ts
// @direct-test-of packages/core/src/devices/placement-report.ts

import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { transitionSessions } from '../../src/agent-sessions/index.js';
import { mintPat } from '../../src/credentials/pat.js';
import { db } from '../../src/db/client.js';
import { agentSessions } from '../../src/db/schema.js';
import {
  provideMasterFailurePorts,
  sweepMasterOutages,
  tellStandingMasterFailures,
} from '../../src/devices/index.js';
import { api } from '../helpers/api.js';
import { bindTestRunner, createTestDevice, rows } from '../helpers/factories.js';
import { seedLandedWorld, world } from '../helpers/landed-world.js';

const work = vi.hoisted(() => ({ claimable: false, quietlyHeld: false }));
vi.mock('../../src/devices/admissible.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/devices/admissible.js')>()),
  readAdmissibleForProjects: async (ids: readonly string[]) => ({
    items: [],
    refused: [],
    totals: new Map(ids.map((id) => [id, work.claimable ? 1 : 0])),
  }),
}));

const told = {
  operator: [] as string[],
  channel: [] as string[],
  resolved: [] as string[],
  reworded: [] as string[],
  lapsed: [] as string[],
  open: new Set<string>(),
};
const MIN = 60_000;

beforeEach(() => {
  work.claimable = false;
  work.quietlyHeld = false;
  told.lapsed = [];
  told.operator = [];
  told.channel = [];
  told.resolved = [];
  told.reworded = [];
  told.open = new Set();
  provideMasterFailurePorts({
    wakeMasters: async () => undefined,
    tellOwner: async (n) => {
      told.operator.push(`${n.title} | ${n.summary}`);
      told.open.add(n.entityId);
    },
    tellChannel: async (n) => {
      told.channel.push(n.key);
    },
    lapseChannel: async (n) => {
      told.lapsed.push(n.key);
    },
    boardOf: async () => ({ waiting: work.claimable, quietlyHeld: work.quietlyHeld }),
    untellOwner: async (id) => {
      told.resolved.push(id);
      told.open.delete(id);
    },
    rewordOwner: async (n) => {
      if (!told.open.has(n.entityId)) return 0;
      told.reworded.push(`${n.entityId} | ${n.summary} | ${n.nextStep}`);
      return 1;
    },
  });
});

async function box(): Promise<{ token: string; deviceId: string }> {
  const deviceId = await createTestDevice(world.ownerId);
  await bindTestRunner(world.projectId, deviceId);
  const pat = await mintPat({
    permissions: ['*'],
    userId: world.ownerId,
    name: `box-${deviceId.slice(0, 8)}`,
    deviceId,
    projectIds: [world.projectId],
  });
  return { token: pat.plaintext, deviceId };
}

const boxToken = async () => (await box()).token;

const failing = (over: Record<string, unknown> = {}) => ({
  projectId: world.projectId,
  slug: 'sid-growth',
  name: 'forge-master-sid-growth',
  attempts: 2,
  errorKind: 'ArgumentListTooLong',
  firstAt: Math.floor((Date.now() - 17 * MIN) / 1000),
  at: Math.floor(Date.now() / 1000),
  detail: 'claude --bg: Argument list too long (os error 7)',
  ...over,
});

const beat = (token: string, failingList: unknown[], stoppedList: unknown[] = []) =>
  api(token, 'POST', '/api/devices/heartbeat', {
    masterPlacements: { stopped: stoppedList, failing: failingList },
  });

const liveMaster = async (
  status: string,
  updatedAt: Date,
  detail: string | null = null,
  deviceId: string | null = null,
) => {
  await rows(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, created_at, metadata)
    VALUES ('00000000-0000-4000-8000-0000000000a1', ${world.projectId}, 'system', 'running', now(), '{}'::jsonb)
    ON CONFLICT DO NOTHING`);
  await rows(sql`
    INSERT INTO agent_sessions (project_id, pipeline_run_id, device_id, kind, status, failure_detail, created_at, updated_at)
    VALUES (${world.projectId}, '00000000-0000-4000-8000-0000000000a1', ${deviceId}, 'master', ${status}, ${detail},
            ${updatedAt.toISOString()}, ${updatedAt.toISOString()})`);
};

const outages = () =>
  rows<{ recovered_at: string | null; trigger: string }>(
    sql`SELECT recovered_at, trigger FROM master_outages WHERE project_id = ${world.projectId}::uuid`,
  );

describe('ISS-2259: one alert per outage of a project master', () => {
  it('c1: a placement failing 16 minutes alerts the operator and the channel once, naming the last error', async () => {
    await seedLandedWorld();
    const token = await boxToken();
    expect(
      (await beat(token, [failing({ firstAt: Math.floor((Date.now() - 15 * MIN) / 1000) })]))
        .status,
    ).toBe(200);
    expect(told.operator).toEqual([]);
    await beat(token, [failing()]);
    await beat(token, [failing({ attempts: 3 })]);
    expect(told.operator).toHaveLength(1);
    expect(told.operator[0]).toContain('Argument list too long');
    expect(told.channel).toHaveLength(1);
    expect(await outages()).toHaveLength(1);
  });

  it('c4: two failures with work raise none, the third raises exactly one', async () => {
    await seedLandedWorld();
    const token = await boxToken();
    work.claimable = true;
    const recent = Math.floor((Date.now() - 3 * MIN) / 1000);
    await beat(token, [failing({ attempts: 2, firstAt: recent })]);
    expect(told.operator).toEqual([]);
    await beat(token, [failing({ attempts: 3, firstAt: recent })]);
    await beat(token, [failing({ attempts: 3, firstAt: recent })]);
    expect(told.operator).toHaveLength(1);
    expect(told.channel).toHaveLength(1);
  });

  it('c2: claimable work and no live master for 15 minutes alerts once with no box report', async () => {
    await seedLandedWorld();
    await boxToken();
    work.claimable = true;
    const now = new Date();
    await liveMaster('failed', new Date(now.getTime() - 14 * MIN));
    expect((await sweepMasterOutages(now)).raised).toBe(0);
    const later = new Date(now.getTime() + 2 * MIN);
    expect((await sweepMasterOutages(later)).raised).toBe(1);
    expect((await sweepMasterOutages(new Date(later.getTime() + MIN))).raised).toBe(0);
    expect(told.operator).toHaveLength(1);
    expect(told.channel).toHaveLength(1);
  });

  it('c6: a master gone 61 minutes with no placement attempts and no work alerts exactly once; 59 does not', async () => {
    await seedLandedWorld();
    await boxToken();
    const now = new Date();
    await liveMaster('cancelled_stale', new Date(now.getTime() - 59 * MIN));
    expect((await sweepMasterOutages(now)).raised).toBe(0);
    expect((await sweepMasterOutages(new Date(now.getTime() + 2 * MIN))).raised).toBe(1);
    expect((await sweepMasterOutages(new Date(now.getTime() + 3 * MIN))).raised).toBe(0);
    expect(told.operator).toHaveLength(1);
  });

  it("c6: an idle retirement with no work is nobody's outage", async () => {
    await seedLandedWorld();
    await boxToken();
    const now = new Date();
    await liveMaster('completed', new Date(now.getTime() - 300 * MIN), 'idle, children done');
    expect((await sweepMasterOutages(now)).raised).toBe(0);
  });

  it('ISS-2283 c46: a master that exited with nothing owed and was not re-placed alerts once after an hour', async () => {
    await seedLandedWorld();
    await boxToken();
    const now = new Date();
    await liveMaster('completed', new Date(now.getTime() - 59 * MIN), 'terminal session vanished');
    expect((await sweepMasterOutages(now)).raised).toBe(0);
    expect((await sweepMasterOutages(new Date(now.getTime() + 2 * MIN))).raised).toBe(1);
    expect((await sweepMasterOutages(new Date(now.getTime() + 3 * MIN))).raised).toBe(0);
    expect(told.operator).toHaveLength(1);
    expect(told.operator[0]).toContain('terminal session vanished');
    expect(told.channel).toHaveLength(1);
  });

  it('ISS-2283 FB-1735: a master that ended over a board only Forge-watched holds keep is no outage at 61 or 125 minutes', async () => {
    await seedLandedWorld();
    await boxToken();
    work.quietlyHeld = true;
    const now = new Date();
    await liveMaster('completed', now, 'terminal session vanished');
    expect((await sweepMasterOutages(new Date(now.getTime() + 61 * MIN))).raised).toBe(0);
    expect((await sweepMasterOutages(new Date(now.getTime() + 125 * MIN))).raised).toBe(0);
    expect(told.operator).toEqual([]);
    expect(told.channel).toEqual([]);
    // the hold lapses and its row waits again: the master is owed, and absent, so it is an outage once
    work.quietlyHeld = false;
    work.claimable = true;
    expect((await sweepMasterOutages(new Date(now.getTime() + 126 * MIN))).raised).toBe(1);
  });

  it('ISS-2283 FB-1727: a box still naming a failed start opens no outage while a master serves', async () => {
    await seedLandedWorld();
    const token = await boxToken();
    await liveMaster('running', new Date());
    await beat(token, [failing({ attempts: 3 })]);
    expect(told.operator).toEqual([]);
    expect(told.channel).toEqual([]);
    expect(await outages()).toEqual([]);
  });

  it('c3: when the master is placed again exactly one recovery line follows', async () => {
    await seedLandedWorld();
    await boxToken();
    const now = new Date();
    await liveMaster('failed', new Date(now.getTime() - 90 * MIN));
    await sweepMasterOutages(now);
    expect(told.channel).toHaveLength(1);
    await liveMaster('running', now);
    expect((await sweepMasterOutages(new Date(now.getTime() + MIN))).recovered).toBe(1);
    expect((await sweepMasterOutages(new Date(now.getTime() + 2 * MIN))).recovered).toBe(0);
    expect(told.channel).toHaveLength(2);
    expect(told.channel[1]).toMatch(/^master-outage-recovered:/);
    expect(told.resolved).toHaveLength(1);
    // FB-1727: the outage's own notice lapses, so the master placed again does not settle it by hand
    expect(told.lapsed).toEqual([told.channel[0]]);
    expect((await outages())[0]?.recovered_at).not.toBeNull();
  });

  it('ISS-2234 c5: the box stopping after its bound rewords the one standing notice, telling nobody again', async () => {
    await seedLandedWorld();
    const token = await boxToken();
    await beat(token, [failing()]);
    expect(told.operator).toHaveLength(1);
    expect(told.operator[0]).toContain('failing past the minutes');

    // the sixth failed start: the box names it stopped, and no longer failing
    await beat(token, [], [failing({ attempts: 6 })]);
    await tellStandingMasterFailures(new Date());
    expect(told.operator).toHaveLength(1);
    expect(told.channel).toHaveLength(1);
    expect(told.reworded).toHaveLength(1);
    expect(told.reworded[0]).toMatch(/^master-outage:/);
    expect(told.reworded[0]).toContain('stopped trying');
    expect(told.reworded[0]).toContain('restart the runner daemon');
    expect(told.reworded[0]).not.toContain('placed again on the next sweep');
    expect((await outages())[0]?.trigger).toBe('placement_stopped');

    // later beats and sweeps over the same stop reword nothing more
    await beat(token, [], [failing({ attempts: 6 })]);
    await tellStandingMasterFailures(new Date());
    expect(told.reworded).toHaveLength(1);
    expect(told.operator).toHaveLength(1);
  });
});

describe('ISS-2422 c2: a master start bound is told when the box reports it', () => {
  it('the bound alerts when the box reports it, though the old session still beats, and stays told when the process goes', async () => {
    await seedLandedWorld();
    const { token, deviceId } = await box();
    await liveMaster('running', new Date(), null, deviceId);
    const refused = (attempts: number) =>
      failing({ attempts, errorKind: 'StartRefused', detail: 'its process 2691086 still runs' });

    // the old process runs and its session beats: the refused starts reach the bound
    await beat(token, [refused(5)]);
    await beat(token, [], [refused(6)]);
    expect(told.operator).toHaveLength(1);
    expect(told.operator[0]).toContain('could not be started');
    expect(told.channel).toHaveLength(1);
    expect((await outages())[0]?.trigger).toBe('placement_stopped');
    await rows(sql`UPDATE agent_sessions SET updated_at = now() WHERE device_id = ${deviceId}`);
    await beat(token, [], [refused(6)]);
    await tellStandingMasterFailures(new Date());
    expect(told.operator).toHaveLength(1);

    // the process goes: its session ends and the box lifts the bound
    await transitionSessions(db, {
      to: 'failed',
      set: { updatedAt: new Date() },
      where: eq(agentSessions.projectId, world.projectId),
      reason: 'its process was read gone',
      actor: { type: 'sweeper' },
      source: 'master-outage-alert-e2e',
    });
    await beat(token, []);
    await tellStandingMasterFailures(new Date());
    await sweepMasterOutages(new Date());
    expect(told.operator).toHaveLength(1);
    expect(told.channel).toHaveLength(1);
    expect(await outages()).toEqual([{ recovered_at: null, trigger: 'placement_stopped' }]);
  });

  it('a bound the box lifts before its telling went out is told then, not dropped', async () => {
    await seedLandedWorld();
    const { token, deviceId } = await box();
    await liveMaster('running', new Date(), null, deviceId);
    let down = true;
    provideMasterFailurePorts({
      wakeMasters: async () => undefined,
      tellOwner: async (n) => {
        if (down) throw new Error('notices unreachable');
        told.operator.push(n.title);
      },
      tellChannel: async (n) => {
        told.channel.push(n.key);
      },
      lapseChannel: async () => undefined,
      boardOf: async () => ({ waiting: false, quietlyHeld: false }),
      untellOwner: async () => undefined,
      rewordOwner: async () => 0,
    });
    await beat(token, [], [failing({ attempts: 6, errorKind: 'StartRefused' })]);
    expect(told.operator).toEqual([]);
    down = false;
    await beat(token, []);
    expect(told.operator).toHaveLength(1);
    expect(told.operator[0]).toContain('could not be started');
  });

  it('a box that stopped placing alerts nobody while another box serves the master', async () => {
    await seedLandedWorld();
    const { token } = await box();
    const other = await box();
    await liveMaster('running', new Date(), null, other.deviceId);
    await beat(token, [], [failing({ attempts: 6, errorKind: 'StartRefused' })]);
    await tellStandingMasterFailures(new Date());
    expect(told.operator).toEqual([]);
    expect(await outages()).toEqual([]);
  });
});

describe('ISS-2284 c80: a master parked at a dialog is down, though its session is live', () => {
  const park = async (minutesAgo: number) => {
    await liveMaster('running', new Date());
    const dialog = {
      text: 'forge-master-p: waits on dialog open',
      source: 'pane',
      seenAt: new Date(Date.now() - minutesAgo * MIN).toISOString(),
    };
    await rows(sql`
      UPDATE agent_sessions SET metadata = ${JSON.stringify({ paneDialog: dialog })}::jsonb
       WHERE project_id = ${world.projectId}::uuid AND kind = 'master'`);
  };

  it('alerts once after five minutes, naming the dialog, and recovers when it is answered', async () => {
    await seedLandedWorld();
    await park(6);
    await sweepMasterOutages();
    await sweepMasterOutages();
    expect(told.operator).toHaveLength(1);
    expect(told.operator[0]).toContain('waits on dialog open');
    expect(told.channel).toHaveLength(1);
    expect(await outages()).toEqual([{ recovered_at: null, trigger: 'parked_at_dialog' }]);
    await rows(sql`
      UPDATE agent_sessions SET metadata = '{"paneDialog": null}'::jsonb
       WHERE project_id = ${world.projectId}::uuid AND kind = 'master'`);
    await sweepMasterOutages();
    expect(told.resolved).toHaveLength(1);
    expect((await outages())[0]?.recovered_at).not.toBeNull();
  });

  it('says nothing of a dialog that has stood four minutes', async () => {
    await seedLandedWorld();
    await park(4);
    await sweepMasterOutages();
    expect(told.operator).toEqual([]);
  });
});

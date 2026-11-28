/**
 * ISS-1486: a project bound to a Linux box and a Mac it opens on demand sends the iOS work to the
 * Mac and everything else to the Linux box.
 *
 * - A device's platform is a capability the router derives (`os`); hand-writing one is refused.
 * - An issue's `needs:macos` label reaches the job it creates as `requiredCapabilities.os`; the
 *   pool offers that job to the Mac alone and a claim from the Linux box is refused
 *   POOL_CAPABILITY_UNMET.
 * - A box marked `capabilities.exclusive` is never offered, nor may it claim, a job that declares
 *   nothing.
 * - A job whose matching box is not online reads, where the owner reads it, that it waits for a
 *   macOS device to come online, and the wait ends when that box heartbeats.
 *
 * @direct-test-of packages/core/src/runners/capabilities.ts
 * @direct-test-of packages/core/src/lib/needs-label.ts
 * @direct-test-of packages/core/src/runners/capability-claim.ts
 * @direct-test-of packages/core/src/jobs/needs.ts
 * @direct-test-of packages/core/src/jobs/queued-gates.ts
 * @direct-test-of packages/core/src/devices/pool.ts
 * @direct-test-of packages/core/src/runs/standing-live.ts
 */

import { randomUUID } from 'node:crypto';
import { sayEn } from '@forge/contracts/said';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

type Box = 'linux' | 'mac';

const boxes = {} as Record<Box, { device: string; runner: string; pat: string }>;
let projectId = '';
let adminId = '';
let person = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const { mintPat } = await import('../../src/credentials/pat.js');
  const admin = await createTestUser({ verified: true });
  adminId = admin.id;
  projectId = (await createTestProject(admin.id)).id;
  await addProjectMember(projectId, admin.id, 'admin');
  person = await userToken(admin.id);
  for (const name of ['linux', 'mac'] as const) {
    const device = await createTestDevice(admin.id);
    if (name === 'mac')
      await db.execute(sql`UPDATE devices SET platform = 'macos' WHERE id = ${device}`);
    const runner = await bindTestRunner(projectId, device);
    const pat = (
      await mintPat({
        permissions: ['*'],
        userId: admin.id,
        name: `box-${name}`,
        deviceId: device,
        projectIds: [projectId],
      })
    ).plaintext;
    boxes[name] = { device, runner, pat };
  }
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const asBox = async (box: Box, method: 'GET' | 'POST', path: string, body?: unknown) => {
  const res = await api(boxes[box].pat, method, path, body);
  return { status: res.status, body: res.body as Doc };
};

/** Only these boxes heartbeat, so only they are online. */
async function online(...which: Box[]): Promise<void> {
  await db.execute(sql`UPDATE runners SET last_seen_at = NULL WHERE project_id = ${projectId}`);
  for (const box of which) {
    await db.execute(sql`UPDATE runners SET last_seen_at = now() WHERE id = ${boxes[box].runner}`);
  }
}

async function markExclusive(box: Box, on: boolean): Promise<void> {
  const res = await api(
    person,
    'PATCH',
    `/api/projects/${projectId}/runners/${boxes[box].runner}`,
    {
      capabilities: on ? { exclusive: true } : {},
    },
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function offered(box: Box, jobId: string): Promise<boolean> {
  const res = await asBox(box, 'GET', `/api/devices/me/pool?projectId=${projectId}`);
  expect(res.status).toBe(200);
  return (res.body.items as Array<{ jobId: string }>).some((item) => item.jobId === jobId);
}

/** The project's label of that name, attached to the issue. */
async function attachLabel(issueId: string, name: string): Promise<void> {
  const [label] = await db.execute<{ id: string }>(sql`
    INSERT INTO labels (project_id, name, color) VALUES (${projectId}, ${name}, '#888888')
    ON CONFLICT (project_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`);
  await db.execute(
    sql`INSERT INTO issue_labels (issue_id, label_id) VALUES (${issueId}, ${label?.id})`,
  );
}

let seq = 100;
/** A queued job of a fresh issue, minted through the door a person or master calls. */
async function mintJob(labelNames: string[]): Promise<{ jobId: string; payload: Doc }> {
  const issue = await createTestIssue(projectId, adminId, seq++, {
    status: 'in_progress',
    createdAt: new Date(),
  });
  for (const name of labelNames) await attachLabel(issue.id, name);
  const res = await api(person, 'POST', `/api/projects/${projectId}/jobs`, {
    type: 'custom',
    issueId: issue.id,
    payload: { promptString: 'build it' },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const body = res.body as Doc;
  return { jobId: String(body.id), payload: body.payload as Doc };
}

describe('a device platform is a capability the router derives', () => {
  it('matches os without any hand-written capabilities, and refuses writing one', async () => {
    await online('linux', 'mac');
    const { onlineCapableDeviceIds } = await import('../../src/runners/select.js');
    expect(await onlineCapableDeviceIds(projectId, { os: 'macos' })).toEqual([boxes.mac.device]);
    expect(await onlineCapableDeviceIds(projectId, { os: 'linux' })).toEqual([boxes.linux.device]);
    expect((await onlineCapableDeviceIds(projectId, {})).sort()).toEqual(
      [boxes.linux.device, boxes.mac.device].sort(),
    );

    const written = await api(
      person,
      'PATCH',
      `/api/projects/${projectId}/runners/${boxes.linux.runner}`,
      {
        capabilities: { os: 'macos' },
      },
    );
    expect(written.status).toBe(400);
    expect(JSON.stringify(written.body)).toContain(
      'capabilities.os is derived from the device platform',
    );
    const mark = await api(
      person,
      'PATCH',
      `/api/projects/${projectId}/runners/${boxes.mac.runner}`,
      {
        capabilities: { exclusive: 'yes' },
      },
    );
    expect(mark.status).toBe(400);
    expect(JSON.stringify(mark.body)).toContain('capabilities.exclusive must be true or false');
  });
});

describe('an issue that needs a platform sends its job there', () => {
  it('stamps requiredCapabilities from the needs label, offers the job to the Mac alone and refuses the Linux claim', async () => {
    await online('linux', 'mac');
    const { jobId, payload } = await mintJob(['needs:macos']);
    expect(payload.requiredCapabilities).toEqual({ os: 'macos' });
    expect(await offered('mac', jobId)).toBe(true);
    expect(await offered('linux', jobId)).toBe(false);

    const claim = await asBox('linux', 'POST', '/api/devices/me/pool/prepare', {
      jobId,
      sessionId: randomUUID(),
    });
    expect(claim.body?.error?.code).toBe('POOL_CAPABILITY_UNMET');
    expect(JSON.stringify(claim.body)).toContain('needs a macOS device');
  });

  it('refuses by name a needs label that names no platform and an issue carrying two', async () => {
    const bad = await api(person, 'POST', `/api/projects/${projectId}/labels`, {
      name: 'needs:amiga',
      color: '#123456',
    });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('one of macos, linux, windows');

    const issue = await createTestIssue(projectId, adminId, seq++, {
      status: 'in_progress',
      createdAt: new Date(),
    });
    for (const name of ['needs:macos', 'needs:linux']) await attachLabel(issue.id, name);
    const two = await api(person, 'POST', `/api/projects/${projectId}/jobs`, {
      type: 'custom',
      issueId: issue.id,
      payload: { promptString: 'build it' },
    });
    expect(two.status).toBe(422);
    expect(JSON.stringify(two.body)).toContain('more than one platform label');

    const shape = await api(person, 'POST', `/api/projects/${projectId}/jobs`, {
      type: 'custom',
      payload: { promptString: 'x', requiredCapabilities: { os: 'beos' } },
    });
    expect(shape.status).toBe(422);
    expect(JSON.stringify(shape.body)).toContain(
      'requiredCapabilities.os must be one of macos, linux, windows',
    );
  });
});

describe('work that declares nothing never reaches a box bound for one platform', () => {
  it('keeps an undeclared job off the exclusive Mac, offer and claim alike', async () => {
    await online('linux', 'mac');
    await markExclusive('mac', true);
    const { jobId, payload } = await mintJob([]);
    expect(payload.requiredCapabilities).toBeUndefined();
    expect(await offered('linux', jobId)).toBe(true);
    expect(await offered('mac', jobId)).toBe(false);

    const claim = await asBox('mac', 'POST', '/api/devices/me/pool/prepare', {
      jobId,
      sessionId: randomUUID(),
    });
    expect(claim.body?.error?.code).toBe('POOL_CAPABILITY_UNMET');
    expect(JSON.stringify(claim.body)).toContain('bound only for work that does');

    // the same Mac, once it is not exclusive, is one box among the two
    await markExclusive('mac', false);
    expect(await offered('mac', jobId)).toBe(true);
    await markExclusive('mac', true);
  });
});

describe('a job waiting for a device that is not online says so', () => {
  it('reads that it waits for a macOS device to come online, and stops reading it once the Mac is up', async () => {
    const { jobId } = await mintJob(['needs:macos']);
    const { gateReasonsForQueuedJobsIn } = await import('../../src/jobs/queued-gates.js');

    await online('linux');
    expect((await gateReasonsForQueuedJobsIn([projectId])).get(jobId)).toBe('capability_unmet');

    const runId = String(
      (
        await db.execute<{ pipeline_run_id: string }>(
          sql`SELECT pipeline_run_id FROM jobs WHERE id = ${jobId}`,
        )
      )[0]?.pipeline_run_id,
    );
    const standing = await api(person, 'GET', `/api/projects/${projectId}/runs/standing`);
    expect(standing.status).toBe(200);
    const item = ((standing.body as Doc).items as Doc[]).find(
      (i) => i.runId === runId || i.id === runId,
    );
    expect(item, JSON.stringify(standing.body).slice(0, 800)).toBeDefined();
    expect(item?.waitingOn.kind).toBe('gate');
    expect(item?.waitingOn.gate).toBe('capability_unmet');
    expect(sayEn(item?.waitingOn.says.rule)).toContain('waits for a macOS device to come online');

    await online('linux', 'mac');
    expect((await gateReasonsForQueuedJobsIn([projectId])).get(jobId)).toBeUndefined();
  });

  it('reads that an undeclared job waits for a device not reserved for platform-only work while only the Mac is up', async () => {
    const { jobId } = await mintJob([]);
    const { gateReasonsForQueuedJobsIn } = await import('../../src/jobs/queued-gates.js');
    await online('mac');
    expect((await gateReasonsForQueuedJobsIn([projectId])).get(jobId)).toBe('capability_unmet');
  });
});

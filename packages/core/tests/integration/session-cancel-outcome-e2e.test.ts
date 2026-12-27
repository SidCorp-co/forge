// @direct-test-of packages/core/src/pipeline/runs-cascade.ts
// @direct-test-of packages/core/src/agent-sessions/service.ts
// @direct-test-of packages/core/src/me/pulse-quality.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeWorld,
  ok,
  type Reply,
  refusalCodes,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestRunSession,
  createTestUser,
  rows,
} from '../helpers/factories.js';

type Who = 'owner' | 'box';
let say: (who: Who, method: string, path: string, body?: unknown) => Promise<Reply>;
let projectId = '';
let box = '';

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const { issueDeviceCredential } = await import('../../src/devices/credential.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  box = await createTestDevice(ownerId);
  await bindTestRunner(projectId, box);
  say = requester(app, {
    owner: await signUserToken(ownerId),
    box: await issueDeviceCredential({ deviceId: box, holderUserId: ownerId }),
  });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

async function liveRun(): Promise<{ runId: string; sessionId: string }> {
  const runId = await createTestRunSession(projectId, box, new Date(), null);
  const [s] = await rows<{ id: string }>(
    sql`SELECT id FROM agent_sessions WHERE pipeline_run_id = ${runId}`,
  );
  return { runId, sessionId: s?.id ?? '' };
}

async function sessionOf(id: string) {
  const [row] = await rows<{ status: string; failure_reason: string | null }>(
    sql`SELECT status, failure_reason FROM agent_sessions WHERE id = ${id}`,
  );
  return row;
}

type Pulse = { quality: { sessionFailures: Array<{ count: number }> } };

async function pulseFailures(): Promise<number> {
  const pulse = ok(await say('owner', 'GET', '/api/me/pulse')) as Pulse;
  return pulse.quality.sessionFailures.reduce((n, f) => n + f.count, 0);
}

describe('ISS-2163: a cancel is recorded as a cancel', () => {
  it('a cancelled run writes its child sessions cancelled, and the pulse counts no failure', async () => {
    const { runId, sessionId } = await liveRun();
    const before = await pulseFailures();
    ok(await say('owner', 'POST', `/api/pipeline-runs/${runId}/cancel`, {}));
    expect(await sessionOf(sessionId)).toEqual({
      status: 'cancelled',
      failure_reason: 'pipeline_cancelled',
    });
    expect(await pulseFailures()).toBe(before);
  });

  it('a person cancelling a session ends it cancelled, and the box cannot move it after', async () => {
    const { sessionId } = await liveRun();
    const before = await pulseFailures();
    ok(await say('owner', 'POST', `/api/agent-sessions/${sessionId}/cancel`, {}));
    expect((await sessionOf(sessionId))?.status).toBe('cancelled');
    const late = await say('box', 'PATCH', `/api/agent-sessions/${sessionId}`, {
      status: 'completed',
    });
    expect(refusalCodes(late)).toContain('SESSION_CANCELLED');
    expect((await sessionOf(sessionId))?.status).toBe('cancelled');
    expect(await pulseFailures()).toBe(before);
  });

  it('a job ending after a person cancelled its session leaves it cancelled', async () => {
    const { sessionId, runId } = await liveRun();
    ok(await say('owner', 'POST', `/api/agent-sessions/${sessionId}/cancel`, {}));
    const jobId = randomUUID();
    const { syncAgentSessionLifecycle } = await import('../../src/jobs/agent-session-link.js');
    await syncAgentSessionLifecycle(
      {
        id: jobId,
        projectId,
        pipelineRunId: runId,
        agentSessionId: sessionId,
        deviceId: box,
        status: 'done',
        error: null,
      } as never,
      'done',
    );
    expect((await sessionOf(sessionId))?.status).toBe('cancelled');
  });
});

// A project's master as the product places one: its checkout credential and a live master session.

import { mintPat } from '../../src/credentials/pat.js';
import { workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { createTestDevice } from './factories.js';

export async function placedMasterToken(
  userId: string,
  projectId: string,
  onDevice?: string,
): Promise<string> {
  const { ensureMasterSession } = await import('../../src/devices/index.js');
  const deviceId = onDevice ?? (await createTestDevice(userId));
  await ensureMasterSession({ deviceId, projectId, name: 'forge-master' });
  const pat = await mintPat({
    permissions: ['*'],
    userId,
    name: workspaceTokenNameFor(deviceId, projectId),
    deviceId,
    projectIds: [projectId],
    grantEpoch: PAT_GRANT_EPOCH,
  });
  return pat.plaintext;
}

export async function supportMaster(
  projectId: string,
): Promise<{ userId: string; token: string; deviceId: string }> {
  const { db } = await import('../../src/db/client.js');
  const { resolveProjectHandle } = await import('../../src/conversations/index.js');
  const handle = await db.transaction((tx) => resolveProjectHandle(tx, projectId));
  const deviceId = await createTestDevice(handle.userId);
  return {
    userId: handle.userId,
    token: await placedMasterToken(handle.userId, projectId, deviceId),
    deviceId,
  };
}

export async function openRunUnderMaster(projectId: string, deviceId: string): Promise<string> {
  const { RUN_SESSION_KIND } = await import('@forge/contracts/agent-sessions');
  const { db } = await import('../../src/db/client.js');
  const { insertSessionRow } = await import('../../src/agent-sessions/index.js');
  const { insertOneShotRun } = await import('../../src/pipeline/index.js');
  const { liveMasterSessionOf } = await import('../../src/devices/index.js');
  const master = await liveMasterSessionOf({ deviceId, projectId });
  return db.transaction(async (tx) => {
    const run = await insertOneShotRun(tx, {
      projectId,
      kind: 'system',
      metadata: { type: RUN_SESSION_KIND, deviceId },
    });
    const row = await insertSessionRow(tx, {
      projectId,
      deviceId,
      pipelineRunId: run.id,
      title: 'run: a builder',
      kind: RUN_SESSION_KIND,
      parentSessionId: master,
      status: 'running',
      startedAt: new Date(),
      lastHeartbeatAt: new Date(),
    });
    return row.id;
  });
}

export async function endRunUnderMaster(sessionId: string): Promise<void> {
  const { eq } = await import('drizzle-orm');
  const { db } = await import('../../src/db/client.js');
  const { agentSessions } = await import('../../src/db/schema.js');
  const { transitionSessions } = await import('../../src/agent-sessions/index.js');
  await transitionSessions(db, {
    to: 'completed',
    set: { updatedAt: new Date() },
    where: eq(agentSessions.id, sessionId),
    reason: 'run_session_closed',
    actor: { type: 'system' },
    source: 'test',
  });
}

export async function declarePaneSeats(deviceId: string): Promise<void> {
  const { sql } = await import('drizzle-orm');
  const { db } = await import('../../src/db/client.js');
  await db.execute(sql`UPDATE devices
    SET capabilities = coalesce(capabilities, '{}'::jsonb) || '{"paneSeats": true}'::jsonb
    WHERE id = ${deviceId}::uuid`);
}

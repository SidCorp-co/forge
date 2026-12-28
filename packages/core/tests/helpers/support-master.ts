// A project's master, placed the way the product places one (ISS-1041, ISS-2095). A box a person
// pairs carries the project's own agent in its checkout
// (`devices/workspace-credential.ts:workspaceHolderFor`), which
// `conversations/handles.ts:resolveProjectHandle` mints with a handle on its org membership: that
// agent is also the handle every conversation of the project opens with. A bare agent user added as
// a member, with no org membership and so no handle, is a shape no door makes; it is taken for the
// project's handle while it is the oldest agent member, and every new thread is then refused
// HANDLE_HAS_NO_NAME and its message dropped, which is what hid ISS-1041's first message.
// Its seat is the box's checkout credential while core holds a live master session for it.

import { mintPat } from '../../src/credentials/pat.js';
import { workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { createTestDevice } from './factories.js';

/** The checkout token of a box whose live master session of `projectId` acts as `userId`. */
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

/** The project's master: its own agent, placed on a box of its own. */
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

/** A run declared under the box's live master of `projectId`, still open; its session id. */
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

/** The run ends, through the kernel transition a box's close takes. */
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

/** The box's runner declares that its panes name their seat on every call (`paneSeats`). */
export async function declarePaneSeats(deviceId: string): Promise<void> {
  const { sql } = await import('drizzle-orm');
  const { db } = await import('../../src/db/client.js');
  await db.execute(sql`UPDATE devices
    SET capabilities = coalesce(capabilities, '{}'::jsonb) || '{"paneSeats": true}'::jsonb
    WHERE id = ${deviceId}::uuid`);
}

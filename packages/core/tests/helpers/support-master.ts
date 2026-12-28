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
export async function supportMaster(projectId: string): Promise<{ userId: string; token: string }> {
  const { db } = await import('../../src/db/client.js');
  const { resolveProjectHandle } = await import('../../src/conversations/index.js');
  const handle = await db.transaction((tx) => resolveProjectHandle(tx, projectId));
  return { userId: handle.userId, token: await placedMasterToken(handle.userId, projectId) };
}

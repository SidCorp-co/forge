// What the assistant's round delivery asks of support: whether a round's asker is the project's
// owner, and the project's own thread of the operations room its organization shares (ISS-1627).
// The assistant reaches it through the port `provideOwnerRound`, which support provides at boot.

import { eq } from 'drizzle-orm';
import type { OwnerRoundPort } from '../assistant/index.js';
import { db } from '../db/client.js';
import { integrationBindings } from '../db/schema.js';
import { grantsOf, supportConfigOf } from './grants.js';
import { projectThreadFor, workingRoomOf } from './project-thread.js';
import { roomsOfProject } from './store.js';

async function askedByOwner(projectId: string, askedByKey: string): Promise<boolean> {
  for (const room of await roomsOfProject(projectId)) {
    if (grantsOf(await supportConfigOf(room)).owner === askedByKey) return true;
  }
  return false;
}

async function threadOf(projectId: string): ReturnType<OwnerRoundPort['threadOf']> {
  const shared = await workingRoomOf(projectId);
  if (!shared) {
    return {
      ok: false,
      reason:
        "the owner's round goes to the project's own thread of the operations room its organization shares, and its organization binds no operations room of scope forge — bind one; the round is not posted anywhere else",
    };
  }
  const at = await projectThreadFor(shared, projectId);
  if (!at.ok) {
    return {
      ok: false,
      reason: `the project's own thread of ${shared.rid}, the operations room its organization shares, could not be opened (${at.why}), so the owner's round is not posted`,
    };
  }
  const [binding] = await db
    .select({ connectionId: integrationBindings.connectionId })
    .from(integrationBindings)
    .where(eq(integrationBindings.id, shared.bindingId))
    .limit(1);
  if (!binding) {
    return {
      ok: false,
      reason: `the operations room ${shared.rid} is bound by a binding that no longer exists, so the owner's round is not posted`,
    };
  }
  return { ok: true, connectionId: binding.connectionId, rid: shared.rid, thread: at.thread };
}

export const ownerRoundPort: OwnerRoundPort = { askedByOwner, threadOf };

import { db } from '../db/client.js';
import { resolveProjectHandle } from './handles.js';
import { attachOpeningHandle } from './participants.js';

/**
 * Makes the projects a channel is about part of a conversation's scope (ISS-2111), so the receiver
 * can place a point on any of them: `place` names the project per point and refuses one outside
 * the scope. A project already in the scope is left as it is.
 */
export async function widenConversationScope(
  conversationId: string,
  projectIds: readonly string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    for (const projectId of projectIds) {
      const handle = await resolveProjectHandle(tx, projectId);
      await attachOpeningHandle(tx, conversationId, handle.userId, projectId);
    }
  });
}

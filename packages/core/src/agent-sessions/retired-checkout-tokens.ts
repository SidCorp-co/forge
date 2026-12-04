/**
 * A session's end revokes the retired checkout tokens it may have held (ISS-1584).
 *
 * A re-mint of a checkout credential keeps the earlier token valid while a session on that checkout
 * is live (`devices/workspace-credential.ts:issueWorkspaceCredential`), bounded by an expiry. Once
 * the last live session on the checkout has ended nothing holds it, so it is revoked here, in the
 * transaction that ends the session, rather than waiting out the bound.
 */

import { and, eq, inArray, notInArray } from 'drizzle-orm';
import { revokeRetiredTokens } from '../credentials/pat.js';
import { retiredWorkspaceTokenPrefixFor } from '../credentials/pat-format.js';
import type { Tx } from '../db/client.js';
import { agentSessions, terminalAgentSessionStatuses } from '../db/schema.js';

/** For each checkout the ended sessions ran on, revoke its retired tokens unless another session is live on it. */
export async function revokeRetiredCheckoutTokens(
  tx: Tx,
  endedSessionIds: readonly string[],
): Promise<void> {
  if (endedSessionIds.length === 0) return;
  const checkouts = await tx
    .selectDistinct({ deviceId: agentSessions.deviceId, projectId: agentSessions.projectId })
    .from(agentSessions)
    .where(inArray(agentSessions.id, [...endedSessionIds]));
  for (const { deviceId, projectId } of checkouts) {
    if (!deviceId || !projectId) continue;
    const [live] = await tx
      .select({ id: agentSessions.id })
      .from(agentSessions)
      .where(
        and(
          eq(agentSessions.deviceId, deviceId),
          eq(agentSessions.projectId, projectId),
          notInArray(agentSessions.status, [...terminalAgentSessionStatuses]),
        ),
      )
      .limit(1);
    if (!live) await revokeRetiredTokens(tx, retiredWorkspaceTokenPrefixFor(deviceId, projectId));
  }
}

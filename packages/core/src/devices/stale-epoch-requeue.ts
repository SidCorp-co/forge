/**
 * A checkout whose live credential predates the menu's grant epoch is provisioned again (ISS-1577).
 * Core mints a checkout's credential itself, at the current epoch, each time it provisions one; a
 * deploy that raises `PAT_GRANT_EPOCH` leaves every earlier checkout holding a token the new routes
 * refuse `PAT_GRANT_PREDATES_ROUTE`, and nobody signed in to mint another. Re-minting at the current
 * epoch is core's own policy, not a re-grant to a person, so the runner is put back in the queue its
 * box's provision sweep already reads: the sweep mints a fresh credential and rewrites the checkout,
 * with no bind, no re-pair and no one signed in. Nothing here reads or returns a credential.
 */

import { RUNNER_PROVISION_MACHINE } from '@forge/contracts/runner-machine';
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { WORKSPACE_TOKEN_NAME_PREFIX } from '../credentials/pat-format.js';
import { PAT_GRANT_EPOCH } from '../credentials/pat-permissions.js';
import { db } from '../db/client.js';
import { personalAccessTokens, runners } from '../db/schema.js';
import { transition } from '../lifecycle/index.js';

/** The device's ready checkouts whose live credential is below the current epoch, put back in the queue; how many. */
export async function requeueStaleEpochCheckouts(deviceId: string): Promise<number> {
  const stale = await db
    .select({ runnerId: runners.id, epoch: personalAccessTokens.grantEpoch })
    .from(runners)
    .innerJoin(
      personalAccessTokens,
      and(
        eq(personalAccessTokens.deviceId, runners.deviceId),
        sql`${personalAccessTokens.name} = ${WORKSPACE_TOKEN_NAME_PREFIX} || ${runners.deviceId}::text || ':' || ${runners.projectId}::text`,
        isNull(personalAccessTokens.revokedAt),
        or(isNull(personalAccessTokens.expiresAt), sql`${personalAccessTokens.expiresAt} > now()`),
        lt(personalAccessTokens.grantEpoch, PAT_GRANT_EPOCH),
      ),
    )
    .where(
      and(
        eq(runners.deviceId, deviceId),
        eq(runners.type, 'claude-code'),
        eq(runners.provisionStatus, 'ready'),
      ),
    );
  if (stale.length === 0) return 0;
  const ids = stale.map((s) => s.runnerId);
  await db.transaction((tx) =>
    transition(tx, RUNNER_PROVISION_MACHINE, {
      to: 'queued',
      where: inArray(runners.id, ids),
      reason: `its credential was minted at grant epoch ${Math.min(...stale.map((s) => s.epoch))}, below the current ${PAT_GRANT_EPOCH}`,
      actor: { type: 'system' },
      source: 'grant-epoch',
      returning: ['id'],
    }),
  );
  return ids.length;
}

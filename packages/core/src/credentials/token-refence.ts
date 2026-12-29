// A box's and an agent account's credential follow the holder's memberships and the box's bindings (ISS-2361); any other token keeps its minted fence.
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { personalAccessTokens, tokenFenceChanges, users } from '../db/schema.js';
import { AGENT_TOKEN_NAME_PREFIX, isDeviceTokenOf } from './pat-format.js';
import { patIsLive } from './pat-live.js';
import { tokenFence } from './token-fence.js';

export interface StoredFence {
  boundProjectId: string | null;
  projectIds: string[] | null;
}

const sameReach = (a: readonly string[] | null, b: readonly string[] | null): boolean =>
  a === null || b === null
    ? a === b
    : a.length === b.length && [...a].sort().join() === [...b].sort().join();

export async function liveBoxCredentialHolders(tx: Tx, deviceId?: string): Promise<string[]> {
  const rows = await tx
    .select({
      userId: personalAccessTokens.userId,
      name: personalAccessTokens.name,
      deviceId: personalAccessTokens.deviceId,
    })
    .from(personalAccessTokens)
    .innerJoin(users, eq(users.id, personalAccessTokens.userId))
    .where(
      and(
        eq(users.kind, 'agent'),
        patIsLive(),
        deviceId === undefined
          ? isNotNull(personalAccessTokens.deviceId)
          : eq(personalAccessTokens.deviceId, deviceId),
      ),
    );
  return [...new Set(rows.filter((r) => isDeviceTokenOf(r.name, r.deviceId)).map((r) => r.userId))];
}

export async function refenceLiveTokens(
  tx: Tx,
  userId: string,
  fenceOf: (deviceId: string | null) => Promise<StoredFence>,
): Promise<number> {
  const live = await tx
    .select({
      id: personalAccessTokens.id,
      name: personalAccessTokens.name,
      deviceId: personalAccessTokens.deviceId,
      boundProjectId: personalAccessTokens.boundProjectId,
      projectIds: personalAccessTokens.projectIds,
    })
    .from(personalAccessTokens)
    .innerJoin(users, eq(users.id, personalAccessTokens.userId))
    .where(and(eq(personalAccessTokens.userId, userId), eq(users.kind, 'agent'), patIsLive()))
    .for('update', { of: personalAccessTokens });
  let moved = 0;
  for (const token of live) {
    const box = isDeviceTokenOf(token.name, token.deviceId);
    if (!box && !token.name.startsWith(AGENT_TOKEN_NAME_PREFIX)) continue;
    const want = await fenceOf(box ? token.deviceId : null);
    const was = tokenFence(token);
    const next = tokenFence(want);
    if (sameReach(was, next)) continue;
    await tx
      .update(personalAccessTokens)
      .set({ boundProjectId: want.boundProjectId, projectIds: want.projectIds })
      .where(eq(personalAccessTokens.id, token.id));
    await tx.insert(tokenFenceChanges).values({
      tokenId: token.id,
      userId: null,
      beforeProjects: was ? [...was] : null,
      afterProjects: [...(next ?? [])],
    });
    moved += 1;
  }
  return moved;
}

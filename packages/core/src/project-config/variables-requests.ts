// A value a room agent asked for is a state of the entry it asks for (ISS-2411): `requested` on the
// entry names each ask still to hear that it was filled, and an entry nobody has filled yet holds no
// value (its fingerprint is null). The first value written at its key takes the entry over
// (`variables-store.ts:insertVariable`, `holdNamedSecret`); the asks clear once their threads are told.

import { randomUUID } from 'node:crypto';
import { parseSecretRef } from '@forge/contracts/project-config';
import type { SecretRequest } from '@forge/contracts/secret-slots';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { projectVariables, VARIABLE_SECRET_SCOPE } from '../db/schema-project-variables.js';
import { valueNameOf } from './variables-store.js';

export interface RequestedEntry {
  id: string;
  projectId: string;
  requested: SecretRequest;
}

const entryOf = (row: typeof projectVariables.$inferSelect): RequestedEntry => ({
  id: row.id,
  projectId: row.projectId,
  requested: row.requested as SecretRequest,
});

/** The entries whose request contains `match`, locked for the caller's transaction where `lock`. */
export async function requestedEntries(
  match: Record<string, unknown>,
  tx: Tx = db,
  lock = false,
): Promise<RequestedEntry[]> {
  const q = tx
    .select()
    .from(projectVariables)
    .where(sql`${projectVariables.requested} @> ${JSON.stringify(match)}::jsonb`);
  return (lock ? await q.for('update') : await q).map(entryOf);
}

/**
 * The entry at `key` and `environment` given `change`'s request, in `tx`: an entry not held yet is
 * made, requested and holding no value. A named secret's key (`secret://scope/name`) is its entry.
 */
export async function requestEntry(
  tx: Tx,
  at: { projectId: string; key: string; environment: string | null },
  change: (held: SecretRequest | null) => SecretRequest,
): Promise<RequestedEntry> {
  const scope =
    at.environment === null
      ? isNull(projectVariables.environment)
      : eq(projectVariables.environment, at.environment);
  const [row] = await tx
    .select()
    .from(projectVariables)
    .where(
      and(eq(projectVariables.projectId, at.projectId), eq(projectVariables.key, at.key), scope),
    )
    .limit(1)
    .for('update');
  if (row) {
    const [changed] = await tx
      .update(projectVariables)
      .set({ requested: change(row.requested) })
      .where(eq(projectVariables.id, row.id))
      .returning();
    if (!changed) throw new Error(`variables: entry ${row.id} vanished inside its own request`);
    return entryOf(changed);
  }
  const id = randomUUID();
  const named = parseSecretRef(at.key);
  const [made] = await tx
    .insert(projectVariables)
    .values({
      id,
      projectId: at.projectId,
      key: at.key,
      environment: at.environment,
      secret: true,
      protected: false,
      secretScope: named?.scope ?? VARIABLE_SECRET_SCOPE,
      secretName: named?.name ?? valueNameOf('v', id),
      fingerprint: null,
      requested: change(null),
    })
    .returning();
  if (!made) throw new Error('variables: the requested entry insert returned no row');
  return entryOf(made);
}

/**
 * Entry `id`'s request replaced, in `tx`; null clears it. An entry left holding neither a value nor a
 * request is removed: nothing asks for it and nothing is stored.
 */
export async function setEntryRequest(
  tx: Tx,
  id: string,
  requested: SecretRequest | null,
): Promise<void> {
  if (requested === null) {
    await tx
      .delete(projectVariables)
      .where(and(eq(projectVariables.id, id), isNull(projectVariables.fingerprint)));
  }
  await tx.update(projectVariables).set({ requested }).where(eq(projectVariables.id, id));
}

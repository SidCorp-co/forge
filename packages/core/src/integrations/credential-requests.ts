// ISS-2411: a room's secret asks for a connection's credential are a state of the connection.

import type { SecretRequest } from '@forge/contracts/secret-slots';
import { eq, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { integrationConnections } from '../db/schema-integrations.js';

export interface RequestedConnection {
  id: string;
  requested: SecretRequest;
}

const connectionOf = (row: typeof integrationConnections.$inferSelect): RequestedConnection => ({
  id: row.id,
  requested: row.requested as SecretRequest,
});

export async function requestedConnections(
  match: Record<string, unknown>,
  tx: Tx = db,
  lock = false,
): Promise<RequestedConnection[]> {
  const q = tx
    .select()
    .from(integrationConnections)
    .where(sql`${integrationConnections.requested} @> ${JSON.stringify(match)}::jsonb`);
  return (lock ? await q.for('update') : await q).map(connectionOf);
}

export async function requestConnection(
  tx: Tx,
  id: string,
  change: (held: SecretRequest | null) => SecretRequest,
): Promise<RequestedConnection | null> {
  const [row] = await tx
    .select()
    .from(integrationConnections)
    .where(eq(integrationConnections.id, id))
    .limit(1)
    .for('update');
  if (!row) return null;
  const [changed] = await tx
    .update(integrationConnections)
    .set({ requested: change(row.requested) })
    .where(eq(integrationConnections.id, id))
    .returning();
  return changed ? connectionOf(changed) : null;
}

export async function setConnectionRequest(
  tx: Tx,
  id: string,
  requested: SecretRequest | null,
): Promise<void> {
  await tx
    .update(integrationConnections)
    .set({ requested })
    .where(eq(integrationConnections.id, id));
}

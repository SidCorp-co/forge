// The deploy bindings an open circuit breaker has taken out of every active read (ISS-2247): their
// connection is inactive, so a deploy path sees no binding at all and only this read can say why.

import { and, eq, isNotNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { type BreakerRecord, integrationConnections } from '../db/schema-integrations.js';
import { integrationBindings } from '../db/schema-project-config.js';

/** How long an open breaker is left alone before a deploy or the health sweep tries the provider again. */
export const BREAKER_COOLDOWN_MS = 10 * 60_000;

const BREAKER_CLOSES =
  'a health check that reaches every target (the hourly health sweep tries one, and Test connection does at once), or re-enabling the connection';

export type OpenBreaker = BreakerRecord & { bindingId: string; closes: string };

/** The breaker a connection carries, as a binding's status reads it; null where none is open. */
export function breakerStanding(record: BreakerRecord | null) {
  return record && !record.closedAt ? { ...record, closes: BREAKER_CLOSES } : null;
}

/** The last breaker that closed itself or was closed, with what closed it; null where none did. */
export function breakerLastClosed(record: BreakerRecord | null) {
  return record?.closedAt ? record : null;
}

export async function openDeployBreakers(projectId: string): Promise<OpenBreaker[]> {
  const rows = await db
    .select({ bindingId: integrationBindings.id, record: integrationConnections.breakerRecord })
    .from(integrationBindings)
    .innerJoin(
      integrationConnections,
      eq(integrationBindings.connectionId, integrationConnections.id),
    )
    .where(
      and(
        eq(integrationBindings.projectId, projectId),
        eq(integrationBindings.role, 'deploy'),
        eq(integrationBindings.active, true),
        eq(integrationConnections.active, false),
        isNotNull(integrationConnections.breakerRecord),
      ),
    );
  return rows.flatMap((r) =>
    r.record ? [{ bindingId: r.bindingId, ...r.record, closes: BREAKER_CLOSES }] : [],
  );
}

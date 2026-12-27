// The deploy bindings an open circuit breaker has taken out of every active read (ISS-2247): their
// connection is inactive, so a deploy path sees no binding at all and only this read can say why.

import { and, eq, isNotNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { type BreakerRecord, integrationConnections } from '../db/schema-integrations.js';
import { integrationBindings } from '../db/schema-project-config.js';

const BREAKER_CLOSES = 'a successful Test connection on the binding, or re-enabling the connection';

export type OpenBreaker = BreakerRecord & { bindingId: string; closes: string };

/** The breaker a connection carries, as a binding's status reads it; null where none is open. */
export function breakerStanding(record: BreakerRecord | null) {
  return record ? { ...record, closes: BREAKER_CLOSES } : null;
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

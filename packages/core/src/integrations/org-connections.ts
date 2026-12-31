// The connections an organization's projects may bind from: its own and the instance's, never a person's.

import { and, desc, eq, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { integrationConnections } from '../db/schema.js';
import type { IntegrationConnectionRow } from './store.js';

export async function listConnectionsOfOrg(orgId: string): Promise<IntegrationConnectionRow[]> {
  return db
    .select()
    .from(integrationConnections)
    .where(
      and(
        eq(integrationConnections.active, true),
        or(
          and(
            eq(integrationConnections.ownerType, 'org'),
            eq(integrationConnections.ownerId, orgId),
          ),
          eq(integrationConnections.ownerType, 'instance'),
        ),
      ),
    )
    .orderBy(desc(integrationConnections.createdAt));
}

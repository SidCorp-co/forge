import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { devices, runners } from '../db/schema.js';

/** One box bound to a project, and the connector names it last reported; null where it has reported none (ISS-2114). */
export interface BoxConnectorReport {
  box: string;
  names: string[] | null;
}

// the runner sends its whole known list as `capabilities.connectors` on every heartbeat
// (runner-transport heartbeat.rs:heartbeat_body), so the column always holds the latest
function namesOf(capabilities: unknown): string[] | null {
  if (!capabilities || typeof capabilities !== 'object') return null;
  const names = (capabilities as { connectors?: unknown }).connectors;
  return Array.isArray(names) && names.every((n) => typeof n === 'string') ? names : null;
}

export async function connectorReportsOf(projectId: string): Promise<BoxConnectorReport[]> {
  const rows = await db
    .selectDistinct({ id: devices.id, name: devices.name, capabilities: devices.capabilities })
    .from(runners)
    .innerJoin(devices, eq(devices.id, runners.deviceId))
    .where(and(eq(runners.projectId, projectId), isNull(devices.disabledAt)));
  return rows
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((r) => ({ box: r.name, names: namesOf(r.capabilities) }));
}

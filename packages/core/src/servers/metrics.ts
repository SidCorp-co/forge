// A machine's figures for its page (ISS-1847, REQ-126 BC-13): read from the monitoring connection of
// the project responsible for the machine, for a project that runs or owns something on it.

import type { ServerMetrics } from '@forge/contracts/servers';
import { machineReadings } from '../monitoring/index.js';
import { listProjectHeads } from '../projects/index.js';
import { serverNamed } from './read.js';
import { otherProjectRefusal, unknownRefusal } from './rules.js';
import type { ServerOutcome } from './service.js';

export async function metricsOfServer(
  projectId: string,
  name: string,
): Promise<ServerOutcome<{ metrics: ServerMetrics | null }>> {
  const [head] = await listProjectHeads([projectId]);
  const slug = head?.slug ?? projectId;
  const named = await serverNamed(name);
  if (!named) return { ok: false, refusals: [unknownRefusal(name, slug)] };
  if (named.projectId !== projectId && !named.services.some((v) => v.projectId === projectId)) {
    const other = otherProjectRefusal(named, projectId, slug);
    return { ok: false, refusals: [other ?? unknownRefusal(name, slug)] };
  }
  return { ok: true, metrics: await machineReadings(named.projectId, named.name) };
}

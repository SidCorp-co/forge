// A machine's figures for its page (ISS-1847, REQ-126 BC-13): read from the monitoring connection of
// the project responsible for the machine, for a project that runs or owns something on it.

import type { ServerMetrics, ServerMetricsReason } from '@forge/contracts/servers';
import { machineReadings } from '../monitoring/index.js';
import { listProjectHeads } from '../projects/index.js';
import { serverNamed } from './read.js';
import { otherProjectRefusal, unknownRefusal } from './rules.js';
import type { ServerOutcome } from './service.js';

export async function metricsOfServer(
  projectId: string,
  name: string,
): Promise<ServerOutcome<{ metrics: ServerMetrics | null; reason?: ServerMetricsReason }>> {
  const [head] = await listProjectHeads([projectId]);
  const slug = head?.slug ?? projectId;
  const named = await serverNamed(name);
  if (!named) return { ok: false, refusals: [unknownRefusal(name, slug)] };
  if (named.projectId !== projectId && !named.services.some((v) => v.projectId === projectId)) {
    const other = otherProjectRefusal(named, projectId, slug);
    return { ok: false, refusals: [other ?? unknownRefusal(name, slug)] };
  }
  const metrics = await machineReadings(named.projectId, named.name);
  if (!metrics) return { ok: true, metrics, reason: 'not_connected' };
  const bare =
    !metrics.unreadable && metrics.cpu === null && metrics.memory === null && metrics.disk === null;
  return bare ? { ok: true, metrics, reason: 'no_figures' } : { ok: true, metrics };
}

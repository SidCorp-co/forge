// A machine's figures for its page (ISS-1847, REQ-126 BC-13): read from the monitoring connection of
// the project responsible for the machine, for a project that runs or owns something on it.

import { MONITORING_SERVER_LABEL } from '@forge/contracts/monitoring';
import type { ServerMetrics, ServerMetricsReason } from '@forge/contracts/servers';
import { machineReadings } from '../monitoring/index.js';
import { listProjectHeads } from '../projects/index.js';
import { serverNamed } from './read.js';
import { otherProjectRefusal, unknownRefusal } from './rules.js';
import type { ServerOutcome } from './service.js';

export async function metricsOfServer(
  projectId: string,
  name: string,
): Promise<
  ServerOutcome<{ metrics: ServerMetrics | null; reason?: ServerMetricsReason; owed?: string }>
> {
  const [head] = await listProjectHeads([projectId]);
  const slug = head?.slug ?? projectId;
  const named = await serverNamed(name);
  if (!named) return { ok: false, refusals: [unknownRefusal(name, slug)] };
  if (named.projectId !== projectId && !named.services.some((v) => v.projectId === projectId)) {
    const other = otherProjectRefusal(named, projectId, slug);
    return { ok: false, refusals: [other ?? unknownRefusal(name, slug)] };
  }
  const metrics = await machineReadings(named.projectId, named.name);
  const [owner] = await listProjectHeads([named.projectId]);
  const holder = owner?.slug ?? named.projectId;
  if (!metrics)
    return { ok: true, metrics, reason: 'not_connected', owed: notConnectedOwed(holder) };
  const bare =
    !metrics.unreadable && metrics.cpu === null && metrics.memory === null && metrics.disk === null;
  return bare
    ? { ok: true, metrics, reason: 'no_figures', owed: noFiguresOwed(holder, named.name) }
    : { ok: true, metrics };
}

/** The machine's page asks the monitoring connection of the project responsible for it; that project binds none. */
export function notConnectedOwed(holder: string): string {
  return `Project ${holder} is responsible for this machine and binds no monitoring connection: its admin binds one (Prometheus or Grafana) to ${holder}.`;
}

/**
 * The connection answers but no series carries this machine's label: the scrape of the machine
 * declares none. The owner of the machine's Prometheus (not Forge) adds the label to its scrape.
 */
export function noFiguresOwed(holder: string, machine: string): string {
  return `The monitoring connection of ${holder} holds no series labelled ${MONITORING_SERVER_LABEL}="${machine}" (node_cpu_seconds_total, node_memory_MemAvailable_bytes, node_filesystem_avail_bytes): whoever runs the Prometheus that scrapes ${machine} declares that label on its scrape and binds that Prometheus to ${holder}.`;
}

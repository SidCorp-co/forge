/**
 * A machine's few figures (ISS-1847, REQ-126 BC-13), asked of the monitoring connection its responsible
 * project already binds, by the `forge_server` label its series carry (the one an alert names a
 * machine by). Forge parses no metrics: each figure is one instant query the server answers.
 */

import { MONITORING_SERVER_LABEL } from '@forge/contracts/monitoring';
import type { ServerMetrics } from '@forge/contracts/servers';
import { instantValue } from '../integrations/prometheus/index.js';
import { bindingOfProject } from './connections.js';

const FILESYSTEMS = 'fstype!~"tmpfs|overlay|squashfs"';

const queriesOf = (machine: string) => {
  const m = `${MONITORING_SERVER_LABEL}="${machine}"`;
  return {
    cpu: `100 * (1 - avg(rate(node_cpu_seconds_total{mode="idle",${m}}[5m])))`,
    memory: `100 * (1 - sum(node_memory_MemAvailable_bytes{${m}}) / sum(node_memory_MemTotal_bytes{${m}}))`,
    disk: `100 * (1 - sum(node_filesystem_avail_bytes{${m},${FILESYSTEMS}}) / sum(node_filesystem_size_bytes{${m},${FILESYSTEMS}}))`,
  };
};

/** Percent used, whole; null where the series is not there. */
const whole = (n: number | null) => (n === null ? null : Math.round(n));

/** The machine's figures, or null where `projectId` binds no monitoring connection. `machine` is a catalogue name, `[a-z0-9-]` only. */
export async function machineReadings(
  projectId: string,
  machine: string,
): Promise<ServerMetrics | null> {
  const held = await bindingOfProject(projectId);
  if (!held) return null;
  const q = queriesOf(machine);
  const [cpu, memory, disk] = await Promise.all([
    instantValue(held.conn, q.cpu),
    instantValue(held.conn, q.memory),
    instantValue(held.conn, q.disk),
  ]);
  return { cpu: whole(cpu), memory: whole(memory), disk: whole(disk) };
}

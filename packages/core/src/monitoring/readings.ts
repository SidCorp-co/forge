/**
 * A machine's few figures (ISS-1847, REQ-126 BC-13), asked of the monitoring connection its responsible
 * project already binds, by the `forge_server` label its series carry (the one an alert names a
 * machine by). Forge parses no metrics: each figure is one instant query the server answers.
 */

import { MONITORING_SERVER_LABEL } from '@forge/contracts/monitoring';
import type { ServerMetrics } from '@forge/contracts/servers';
import { instantRead } from '../integrations/prometheus/index.js';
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
  const reads = await Promise.all([
    instantRead(held.conn, q.cpu),
    instantRead(held.conn, q.memory),
    instantRead(held.conn, q.disk),
  ]);
  // A refused credential is reported as such and never as a missing series, so a person mends the
  // connection instead of looking for an incident on the machine (BC-11).
  const faults = reads.flatMap((r) => (r.ok ? [] : [r]));
  const first = faults.find((r) => r.kind === 'permission_lost') ?? faults[0];
  if (first) {
    return {
      cpu: null,
      memory: null,
      disk: null,
      unreadable: { kind: first.kind, detail: first.why },
    };
  }
  const [cpu = null, memory = null, disk = null] = reads.map((r) => (r.ok ? whole(r.value) : null));
  return { cpu, memory, disk };
}

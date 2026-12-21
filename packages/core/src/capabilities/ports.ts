import { portSlot } from '../lib/port-slot.js';

// What the capability read needs from a module in a later context, handed in by the process entry at
// boot (modules.json `contexts` direction: execution imports no design module). Read only inside a call.

interface CapabilityPorts {
  /** The project's report-intake keys that still admit a report: a name and a prefix, never a secret. */
  liveIntakeKeysOf(projectId: string): Promise<{ product: string; prefix: string }[]>;
}

const slot = portSlot<CapabilityPorts>('capabilities', 'provideCapabilityPorts');
export const provideCapabilityPorts = slot.provide;
export const capabilityPorts = slot.get;

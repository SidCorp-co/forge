import type { ServerEnvironment } from '@forge/contracts/servers';
import type { StoreTrackState } from '@forge/contracts/store-tracks';
import { portSlot } from '../lib/port-slot.js';

/** A way this project has to order a deploy or restart: its own service on a machine, or a deploy connection. */
export type DeployRoute =
  | {
      via: 'server';
      server: string;
      service: string;
      environment: ServerEnvironment;
      /** The deploy and restart acts the machine offers, each with whether it waits for an approval. */
      acts: { action: string; needsApproval: boolean }[];
    }
  | { via: 'connection'; provider: string; label: string; deployDoor: string | null };

// What the capability read needs from a module in a later context, handed in by the process entry at
// boot (modules.json `contexts` direction: execution imports no design module). Read only inside a call.

interface CapabilityPorts {
  /** The project's report-intake keys that still admit a report: a name and a prefix, never a secret. */
  liveIntakeKeysOf(projectId: string): Promise<{ product: string; prefix: string }[]>;
  /** The deploy routes of this project alone: another project's service on the same machine is not one. */
  deployRoutesOf(projectId: string): Promise<DeployRoute[]>;
  /** What each of the project's mobile apps is on in each store track (ISS-2341), apart from its releases. */
  storeTracksOf(projectId: string): Promise<StoreTrackState[]>;
}

const slot = portSlot<CapabilityPorts>('capabilities', 'provideCapabilityPorts');
export const provideCapabilityPorts = slot.provide;
export const capabilityPorts = slot.get;

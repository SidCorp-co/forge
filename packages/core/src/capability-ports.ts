// The capabilities module's port, filled at boot by the process entry: Execution sits before Product
// design in modules.json `contexts`, so the report-intake keys the feedback module owns are handed in
// here from its face rather than imported by capabilities.

import { type DeployRoute, provideCapabilityPorts } from './capabilities/index.js';
import { liveIntakeKeysOf } from './feedback/index.js';
import { INTEGRATION_DOOR_REST_CARDS } from './integration-door/index.js';
import { listBindingsForProject } from './integrations/index.js';
import { serversOfProject } from './servers/index.js';
import { listStoreTracks } from './store-tracks/index.js';

export async function deployRoutesOf(projectId: string): Promise<DeployRoute[]> {
  const [machines, bindings] = await Promise.all([
    serversOfProject(projectId),
    listBindingsForProject(projectId),
  ]);
  const onMachines: DeployRoute[] = machines.flatMap((m) =>
    m.services
      .filter((s) => s.projectId === projectId)
      .map((s) => ({
        via: 'server' as const,
        server: m.name,
        service: s.name,
        environment: m.environment,
        acts: s.actions
          .filter((a) => a.action === 'deploy' || a.action === 'restart')
          .map((a) => ({ action: a.action, needsApproval: a.needsApproval })),
      })),
  );
  const connected: DeployRoute[] = bindings
    .filter((b) => b.binding.role === 'deploy' && b.binding.active && b.connection.active)
    .map((b) => ({
      via: 'connection',
      provider: b.binding.provider,
      label: b.binding.label,
      deployDoor: deployDoorOf(b.binding.provider),
    }));
  return [...onMachines, ...connected];
}

/** The provider's own deploy door, where its integration serves one. */
function deployDoorOf(provider: string): string | null {
  const door = `POST /api/projects/:projectId/integrations/${provider}/deploy`;
  return door in INTEGRATION_DOOR_REST_CARDS ? door : null;
}

export function provideCapabilityHoldings(): void {
  provideCapabilityPorts({ liveIntakeKeysOf, deployRoutesOf, storeTracksOf: listStoreTracks });
}

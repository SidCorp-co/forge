// A deploy want answered with the project's deploy routes and the door each is ordered through (ISS-1693).

import type {
  CapabilityAudience,
  CapabilityCheckAnswer,
  CapabilityHeld,
  CapabilityKind,
} from '@forge/contracts/capability-check';
import type { DeployRoute } from './ports.js';

function heldRoute(
  r: DeployRoute,
  projectId: string,
  audience: CapabilityAudience,
): CapabilityHeld {
  const room = 'support.ask_master to order it: a room orders no deploy';
  if (r.via === 'connection') {
    return {
      kind: 'environment',
      name: `deploy://${r.provider}${r.label ? `/${r.label}` : ''}`,
      what: `this project's ${r.provider} deploy connection: no server approval is asked; a release run that reaches production checks its release approval first`,
      door:
        audience !== 'master'
          ? room
          : r.deployDoor
            ? `${r.deployDoor.replace(':projectId', projectId)} (deploys.run); GET .../integrations/${r.provider}/targets lists what it deploys`
            : `GET /api/projects/${projectId}/config names the environment deployed through it`,
    };
  }
  const acts = r.acts.map(
    (a) =>
      `${a.action} ${a.needsApproval ? 'waits for an approval unless an Auto grant covers it' : 'runs at once'}`,
  );
  return {
    kind: 'environment',
    name: `service://${r.server}/${r.service}`,
    what: `this project's service ${r.service} on ${r.server} (${r.environment}): ${acts.length > 0 ? acts.join(', ') : 'the machine offers no deploy or restart'}`,
    door:
      audience !== 'master'
        ? room
        : `POST /api/projects/${projectId}/servers/commands { "server": "${r.server}", "service": "${r.service}", "action": "${r.acts[0]?.action ?? 'status'}" } (servers.command)`,
  };
}

export function withRoutes(
  answer: Omit<CapabilityCheckAnswer, 'counted'>,
  routes: readonly DeployRoute[],
  audience: CapabilityAudience,
): Omit<CapabilityCheckAnswer, 'counted'> {
  const held = routes.map((r) => heldRoute(r, answer.projectId, audience));
  const say =
    held.length > 0
      ? `Forge holds ${held.length} deploy route${held.length === 1 ? '' : 's'} for this project: ${held.map((h) => `${h.name} (${h.what})`).join('; ')}. Order it through the door named on each.`
      : 'Forge holds no deploy route for this project: no service of it on any machine and no deploy connection. An environment address is not a route; say no route is held, and that a project admin adds one.';
  const kinds: CapabilityKind[] = answer.kinds.filter((k) => k !== 'other');
  if (!kinds.includes('environment')) kinds.push('environment');
  const all = [
    ...held,
    ...answer.held.filter((h) => h.kind !== 'environment' || held.length === 0),
  ];
  return {
    ...answer,
    kinds,
    held: all,
    heldNone: kinds.filter((k) => !all.some((h) => h.kind === k)),
    say,
  };
}

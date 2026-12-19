// Whether the tool Forge replaces still carries something Forge does not (ISS-1847, REQ-126 BC-10):
// every target it runs must be a declared service on a declared machine, and every verb it offers a
// target must exist for that machine's kind. Pure: the caller reads the catalogue.

import {
  type ServerParityCover,
  type ServerParityRow,
  type ServerParityTarget,
  type ServerView,
  serverActionsOf,
} from '@forge/contracts/servers';

/** The Forge action each verb of the old tool is. */
const VERB_ACTION = {
  shell: 'exec',
  restart: 'restart',
  env: 'set_env',
  deploy: 'deploy',
} as const;

/**
 * A target `hub-cnw` is carried by the service of that name and by `hub-cnw-frontend`: the old tool
 * held one target for the site, Forge holds one service per project that runs on it.
 */
export const carriesTarget = (service: string, target: string): boolean =>
  service === target || service === `${target}-frontend`;

export function parityOf(
  targets: readonly ServerParityTarget[],
  machines: readonly ServerView[],
): ServerParityRow[] {
  return targets.map((t) => {
    const covered: ServerParityCover[] = [];
    const gaps: string[] = [];
    for (const m of machines) {
      for (const s of m.services) {
        if (!carriesTarget(s.name, t.name)) continue;
        covered.push({
          machine: m.name,
          service: s.name,
          project: s.projectSlug,
          kind: m.kind,
          environment: m.environment,
        });
        if (m.kind !== t.kind) {
          gaps.push(
            `service ${s.name} sits on ${m.name}, a ${m.kind} machine, but target ${t.name} is a ${t.kind} one`,
          );
        }
        const offered = new Set(serverActionsOf(m.kind, m.environment).map((a) => a.action));
        for (const verb of ['shell', 'restart', 'env'] as const) {
          if (t.commands[verb] && !offered.has(VERB_ACTION[verb])) {
            gaps.push(
              `target ${t.name} offers ${verb}, which a ${m.kind} machine takes no ${VERB_ACTION[verb]} for`,
            );
          }
        }
        const deploy = t.commands.deploy;
        const scripted = deploy === 'script' || deploy === 'script_versioned';
        if (scripted) {
          // a deploy by the operator's script is a `deploy` with a `script` named, on a docker or host machine only
          if (m.kind !== 'docker' && m.kind !== 'host') {
            gaps.push(
              `target ${t.name} deploys through a host script, which a ${m.kind} machine does not run: only a docker or host machine takes a deploy by script`,
            );
          }
        } else if (deploy && deploy !== 'no' && !offered.has('deploy')) {
          gaps.push(`target ${t.name} deploys, which a ${m.kind} machine takes no deploy for`);
        }
        if ((t.commands.named ?? []).length > 0 && !offered.has('read')) {
          gaps.push(
            `target ${t.name} offers named reads (${(t.commands.named ?? []).join(', ')}), which a ${m.kind} machine takes no read for: only a docker or host machine runs the operator's named reads`,
          );
        }
      }
    }
    if (covered.length === 0) {
      gaps.push(
        `no declared service carries target ${t.name}: declare a service named ${t.name} (and ${t.name}-frontend where a frontend project runs on it) with POST /api/projects/<id>/servers/<machine>/services`,
      );
    }
    return { target: t.name, covered, gaps: [...new Set(gaps)] };
  });
}

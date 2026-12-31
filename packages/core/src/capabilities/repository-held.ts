// What the check holds of a repository want: the project's source bindings and the connections that cover it.

import type { CapabilityHeld } from '@forge/contracts/capability-check';
import { holdersSaid } from '../integrations/index.js';
import { bindBody, bindDoor, type SourceAccess } from '../integrations/source-host/index.js';

export function repositoryHeld(
  source: SourceAccess,
  projectId: string,
  master: boolean,
): CapabilityHeld[] {
  const room = 'support.case_say to the project master, which binds it';
  const repository = source.repository ?? 'no declared repository';
  const bound = source.bound.map((b) => ({
    kind: 'repository' as const,
    name: `source-binding://${b.provider}`,
    what: `this project's ${b.provider} source binding on ${b.host} (${repository}), ${b.active ? 'active' : 'switched off'}, agentAccess ${b.agentAccess}`,
    door: master ? `GET /api/projects/${projectId}/bindings` : room,
  }));
  const free = source.covering.filter(
    (c) => !source.bound.some((b) => b.active && b.connectionId === c.connectionId),
  );
  return [
    ...bound,
    ...free.map((c) => ({
      kind: 'repository' as const,
      name: `connection://${c.connectionId}`,
      what: `the organization's connection "${c.name}" (${c.provider}, ${c.evidence}) covers ${repository}. ${holdersSaid(source.admins)}`,
      door: master ? `${bindDoor(c.connectionId)} body ${bindBody(projectId)}` : room,
    })),
  ];
}

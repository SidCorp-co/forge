// Pure guards of a project's server catalogue (ISS-1847, REQ-126): which machine a command may
// address. Each returns a refusal naming the rule, or null. No database, no throwing.

import type { Refusal } from '../lib/refusal.js';

export type ServerOwner = { name: string; projectId: string; projectSlug: string };

/** A project that declared no machine takes no infrastructure command (BC-2). */
export function undeclaredRefusal(projectSlug: string, declared: number): Refusal | null {
  if (declared > 0) return null;
  return {
    code: 'SERVER_PROJECT_UNDECLARED',
    path: '/server',
    detail: `project ${projectSlug} has declared no server, so no infrastructure command runs for it; declare its machines with POST /api/projects/<id>/servers first`,
  };
}

/** A machine of another project is not this project's to command (BC-3): the refusal names both. */
export function otherProjectRefusal(
  owner: ServerOwner,
  commandProjectId: string,
  commandProjectSlug: string,
): Refusal | null {
  if (owner.projectId === commandProjectId) return null;
  return {
    code: 'SERVER_OF_OTHER_PROJECT',
    path: '/server',
    detail: `server ${owner.name} belongs to project ${owner.projectSlug}, not ${commandProjectSlug}; a command addresses only its own project's servers`,
  };
}

export function unknownRefusal(name: string, projectSlug: string): Refusal {
  return {
    code: 'SERVER_UNKNOWN',
    path: '/server',
    detail: `project ${projectSlug} has no server named ${name}; GET /api/projects/<id>/servers lists its machines`,
  };
}

export function nameTakenRefusal(owner: ServerOwner): Refusal {
  return {
    code: 'SERVER_NAME_TAKEN',
    path: '/name',
    detail: `a server named ${owner.name} is already declared, by project ${owner.projectSlug}; a name addresses one machine`,
  };
}

export function holderRefusal(holderId: string, projectSlug: string): Refusal {
  return {
    code: 'SERVER_HOLDER_NOT_MEMBER',
    path: '/holderId',
    detail: `user ${holderId} holds no role on project ${projectSlug}, so cannot hold one of its servers`,
  };
}

export function emptyUpdateRefusal(): Refusal {
  return {
    code: 'SERVER_UPDATE_EMPTY',
    path: '',
    detail: 'a server update changes at least one of role, kind, environment, holderId',
  };
}

// Who holds project.admin on a project, agents' accounts included, in the order to ask them.

import { loadOrgRole, projectOrgOf } from '../lib/authz.js';
import { peopleOf } from '../lib/people.js';
import { holdersOf } from './can.js';

export interface AdminToAsk {
  name: string;
  kind: 'human' | 'agent';
  owner: boolean;
}

const rank = (a: AdminToAsk) => (a.kind === 'agent' ? 0 : a.owner ? 2 : 1);

export async function adminsToAsk(projectId: string): Promise<AdminToAsk[]> {
  const ids = (await holdersOf('project.admin', [projectId])).get(projectId) ?? [];
  const [people, orgId] = await Promise.all([peopleOf(ids), projectOrgOf(projectId)]);
  const admins = await Promise.all(
    [...people].map(async ([id, p]) => ({
      ...p,
      owner: orgId !== null && (await loadOrgRole(orgId, id)) === 'owner',
    })),
  );
  return admins.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

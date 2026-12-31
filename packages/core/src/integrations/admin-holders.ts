// Whom an agent asks for an act that takes project.admin: the admin-holding agent first, the owner last.

import { ADMIN_AGENT_CASE_ROUTE } from '@forge/contracts/cases';
import { forgeReads } from './forge-reads.js';
import type { AdminHolder } from './types.js';

const NAMED = 3;

const listed = (names: string[]) =>
  names.length > NAMED
    ? `${names.slice(0, NAMED).join(', ')} and ${names.length - NAMED} more`
    : names.join(', ');

export function holdersSaid(admins: readonly AdminHolder[]): string {
  const agents = admins.filter((a) => a.kind === 'agent').map((a) => `${a.name} (agent)`);
  const people = admins.filter((a) => a.kind !== 'agent' && !a.owner).map((a) => a.name);
  const owners = admins.filter((a) => a.kind !== 'agent' && a.owner).map((a) => a.name);
  const after = [
    ...(people.length > 0 ? [listed(people)] : []),
    ...(owners.length > 0 ? [`the organization owner ${listed(owners)} last`] : []),
  ].join(', then ');
  if (admins.length === 0) {
    return 'Nobody holds project.admin on this project; an organization admin grants it.';
  }
  const first =
    agents.length > 0
      ? `Ask ${listed(agents)} first, which holds project.admin, by name${after ? `; a person only after: ${after}` : ''}.`
      : `No agent holds project.admin here: ask ${after}.`;
  const route =
    agents.length + people.length > 0
      ? ` Ask it as your own ask: ${ADMIN_AGENT_CASE_ROUTE}; the owner only after it refused or could not, saying what it said.`
      : '';
  return `${first}${route} If you hold project.admin yourself, make the call.`;
}

export async function holdersToAsk(projectId: string): Promise<string> {
  return holdersSaid(await forgeReads().adminHolders(projectId));
}

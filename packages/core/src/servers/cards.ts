// The capability cards of the server catalogue doors a project's master calls over REST (ISS-1847),
// beside their routes (`routes.ts`), keyed by the door as the published contract lists it and built
// into the door catalog by `mcp/rest-cards.ts`.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const SERVERS_REST_CARDS = {
  'POST /api/projects/:id/servers/resolve': {
    purpose:
      'Says whether a machine may be addressed by this project’s commands, refusing an undeclared project or another project’s machine by name.',
    situations: [
      {
        when: 'an operational step names a machine and you are not sure it is declared for the project',
        do: 'resolve the name first; a refusal names the rule, so read it instead of asking the owner for access',
      },
    ],
    practice: [
      'It changes nothing and shows what the machine allows, which of it waits for an approval, and who holds it; a row holds no secret.',
    ],
    example: { server: 'hub-api' },
    redFlag: 'Asking the owner for a machine’s address or key before resolving its name.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a master resolves a machine name and is refused for a machine of another project'],
  },
} satisfies Record<string, CapabilityCardBody>;

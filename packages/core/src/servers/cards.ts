// The capability cards of the server catalogue doors a project's master calls over REST (ISS-1847),
// beside their routes (`routes.ts`), keyed by the door as the published contract lists it and built
// into the door catalog by `mcp/rest-cards.ts`.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const SERVERS_REST_CARDS = {
  'GET /api/projects/:id/servers': {
    purpose:
      'Lists the machines a project declared, each with its environment, holder and the actions a master may run on it, and which of them wait for an approval.',
    situations: [
      {
        when: 'an operational step needs a machine of the project, such as a restart or a log read',
        do: 'read the catalogue for the machine’s name and its actions before asking anyone for access',
      },
    ],
    practice: ['A row holds no secret; a name addresses one machine in one project.'],
    example: {},
    redFlag: 'Asking the owner for a machine’s address or key when the catalogue already lists it.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a master reads which machines its project declared and what each allows'],
  },
} satisfies Record<string, CapabilityCardBody>;

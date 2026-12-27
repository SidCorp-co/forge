// The capability cards of the project archive doors the forge CLI reaches (ISS-1251), beside their
// routes (`routes.ts`), keyed by the door as the published contract lists it and built into the door
// catalog by `mcp/rest-cards.ts`. Written from the CLI's declared routes and the org.admin they take.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const PROJECT_REST_CARDS = {
  'POST /api/projects/:id/archive': {
    purpose: 'Archives a project the organization no longer works, as an org admin.',
    situations: [
      { when: 'a person retires a project', do: 'archive it; its records stay readable' },
    ],
    practice: ['It takes org.admin; unarchive brings it back whole.'],
    example: {},
    // the door's org.admin floor: an agent's credential is refused it
    redFlag: 'An agent archiving a project to quiet its board: archiving is an owner’s decision.',
    family: 'setup',
    audience: ['person'],
    scenarios: ['a project archived only on its owner’s decision'],
  },
  'POST /api/projects/:id/unarchive': {
    purpose: 'Brings an archived project back, as an org admin.',
    situations: [{ when: 'a person resumes work on an archived project', do: 'unarchive it' }],
    practice: ['It takes org.admin.'],
    example: {},
    redFlag: 'An agent unarchiving a project to file work on it without the owner’s word.',
    family: 'setup',
    audience: ['person'],
    scenarios: ['an archived project brought back on its owner’s word'],
  },
  'PATCH /api/projects/:projectId/members/:userId': {
    purpose: 'Changes a project member’s role or the grants it holds beyond the role.',
    situations: [
      {
        when: 'a member needs one more permission, or one fewer',
        do: 'send `addGrants` or `removeGrants` with the names; the rest of its grants stay',
      },
      {
        when: 'you mean to set the whole grant list',
        do: 'send `grants`; a list that would drop a held grant is refused naming it, so add `replace: true` only when dropping is the point',
      },
    ],
    practice: [
      'The answer names `added` and `removed`; read it against what you meant to change.',
      '`grants` with `addGrants` or `removeGrants` is refused; an unknown grant is refused naming its path.',
      'No grant ends on its own, and a field asking for that is refused: lend one with `addGrants`, take it back with `removeGrants`.',
    ],
    example: { addGrants: ['project.admin'] },
    redFlag:
      'Sending a `grants` list of only the new grant: it replaces the held list, which once removed a master’s deploys.run and cancelled two releases.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a master adds one grant without restating the member’s list'],
  },
} satisfies Record<string, CapabilityCardBody>;

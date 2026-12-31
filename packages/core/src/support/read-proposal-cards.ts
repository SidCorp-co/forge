// The cards of the read proposal doors (`read-proposals.ts`, ISS-2095 c64).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const READ_PROPOSAL_REST_CARDS = {
  // read-proposals.ts (ISS-2095 c64): an undeclared read had nobody to ask and no door
  'GET /api/projects/:id/support/read-proposals': {
    purpose:
      'Lists the production reads proposed for the project’s chat bindings, and each decision.',
    situations: [
      {
        when: 'a read is waiting, or you want to know why one was rejected',
        do: 'read the list: each row holds the read, its reason, its status and who decided',
      },
    ],
    practice: ['A proposed read runs for nobody until its status is approved.'],
    example: {},
    redFlag: 'Proposing a read again without reading the decision on the last one.',
    family: 'rooms',
    audience: ['master', 'person'],
    scenarios: ['a run told a read is undeclared, with nobody to ask: FB-1833'],
  },
  'POST /api/projects/:id/support/read-proposals': {
    purpose:
      'Proposes a production read for one of the project’s chat bindings, held for an admin.',
    situations: [
      {
        when: 'a read is refused SUPPORT_READ_UNDECLARED and the work needs it',
        do: 'propose it with its name, what it reads, the fixed argv and each parameter’s pattern',
      },
    ],
    practice: [
      'Name a project secret by its secret:// ref, never a value.',
      'It runs for nobody until a project admin approves it.',
    ],
    example: {
      read: { name: 'jobs.error', summary: 'The last failed jobs', argv: ['/usr/local/bin/jobs'] },
      reason: 'ISS-12 needs the failed job’s error.',
    },
    redFlag: 'Reading production another way while the proposal waits.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a run told a read is undeclared, with nobody to ask: FB-1833'],
  },
  'POST /api/projects/:id/support/read-proposals/:proposal/decision': {
    purpose: 'Approves or rejects a proposed read; approving writes it into the binding’s grant.',
    situations: [
      {
        when: 'a proposed read waits on you as a project admin',
        do: 'read its argv, parameters and secret refs, then approve or reject it with the reason',
      },
    ],
    practice: ['Approving grants the binding ops_reads where it did not hold it.'],
    example: { decision: 'approve', reason: 'The program only reads.' },
    redFlag: 'Approving an argv nobody has read.',
    family: 'rooms',
    audience: ['person'],
    scenarios: ['a run told a read is undeclared, with nobody to ask: FB-1833'],
  },
} satisfies Record<string, CapabilityCardBody>;

// The card of the door a run reads production through, a read its project declares (ISS-707).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const OPS_READ_REST_CARDS = {
  'POST /api/projects/:id/ops-reads/:name': {
    purpose:
      'Runs a production read the project declares, for the run you are, and keeps it on your issue.',
    situations: [
      {
        when: 'the issue you work needs production logs or data to find or prove its cause',
        do: 'run a read the project declares by its name, with your run’s id as run and its parameters as args',
      },
    ],
    practice: [
      'What it printed comes back scrubbed, and the read is kept on your issue as ops.read.',
      'A run that is not live in this project, or a read it does not declare, is refused by name.',
    ],
    example: { run: '3f2b9c1e-7a4d-4e8b-9c2f-1a6d5e4b3c2a', args: { code: 'RIV-68493' } },
    redFlag:
      'Reading production through a credential on your box instead of a read the project declares.',
    family: 'issue-work',
    audience: ['run'],
    scenarios: ['a run reading production through its box’s credential: ISS-707'],
  },
} satisfies Record<string, CapabilityCardBody>;

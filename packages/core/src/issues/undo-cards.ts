// The capability card of the undo door (ISS-1698), beside the route it teaches (`undo-routes.ts`).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const UNDO_CARDS = {
  'POST /api/issues/:id/undo': {
    purpose:
      'Takes a wrongful close back to `awaiting_release`, or a wrongful reopen back to `closed`, by a named act with its reason.',
    situations: [
      {
        when: 'an issue was closed without meeting its criteria, or reopened by something that was not work',
        do: 'send `act` close or reopen with the `reason` it was wrong; the merge mark and release notes stay and nothing is dispatched',
        watch: 'the transition door refuses this move by name: the way back is this door only',
      },
    ],
    practice: [
      'The issue must sit at the status the act undoes, or it is refused UNDO_NOT_APPLICABLE and nothing moves.',
      'Only the run holding the issue or an admin may: anyone else is refused NOT_THE_HOLDER.',
    ],
    example: { act: 'close', reason: 'Criterion 2 was never met on the live build.' },
    redFlag: 'Reopening or re-closing an issue through the transition door to undo a wrong close.',
    family: 'issue-work',
    audience: ['master', 'run'],
    scenarios: ['a wrongful close taken back by the undo act: ISS-1653'],
  },
} satisfies Record<string, CapabilityCardBody>;

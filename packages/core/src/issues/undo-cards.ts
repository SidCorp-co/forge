// The capability card of the undo door (ISS-1698), beside the route it teaches (`undo-routes.ts`).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const UNDO_CARDS = {
  'POST /api/issues/:id/undo': {
    purpose:
      'Takes a wrongful close back to `awaiting_release`, a wrongful reopen back to `closed`, or a mistaken drop back out of `dropped`, by a named act with its reason.',
    situations: [
      {
        when: 'an issue was closed without meeting its criteria, or reopened by something that was not work',
        do: 'send `act` close or reopen with the `reason` it was wrong; the merge mark and release notes stay and nothing is dispatched',
        watch: 'the transition door refuses this move by name: the way back is this door only',
      },
      {
        when: 'an issue was dropped by mistake, within 7 days of its latest drop',
        do: 'send `act` drop with the `reason` the drop was a mistake; the same issue returns to the status it was dropped from, else to `on_hold`, its key, history and edges kept',
        watch: 'file no replacement issue; from 7 days on it is refused UNDO_WINDOW_EXPIRED',
      },
    ],
    practice: [
      'The issue must sit at the status the act undoes, or it is refused UNDO_NOT_APPLICABLE and nothing moves.',
      'A close or reopen is undone by the run holding the issue or an admin (NOT_THE_HOLDER); a drop by anyone who may drop.',
    ],
    example: { act: 'close', reason: 'Criterion 2 was never met on the live build.' },
    redFlag: 'Reopening or re-closing an issue through the transition door to undo a wrong close.',
    family: 'issue-work',
    audience: ['master', 'run'],
    scenarios: [
      'a wrongful close taken back by the undo act: ISS-1653',
      'a mistaken drop taken back instead of filed again: ISS-2314',
    ],
  },
} satisfies Record<string, CapabilityCardBody>;

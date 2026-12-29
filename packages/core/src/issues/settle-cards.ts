// The capability card of the settle door (ISS-1538), kept beside the issue cards it is spread into.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { TRACE_CARDS } from './criteria/trace-cards.js';
import { GATE_LOG_CARDS } from './gate-log-cards.js';
import { UNDO_CARDS } from './undo-cards.js';
import { WATCH_CARDS } from './watches/watch-cards.js';

export const SETTLE_CARDS = {
  'POST /api/issues/:id/events/:eventId/settle': {
    purpose:
      'Ends a decision’s hold by a recorded act: its condition was met, or it no longer stands.',
    situations: [
      {
        when: 'a decision holds the issue on a condition and what it waited for has happened',
        do: 'settle it with why and what met it (a verdict, a record on the issue, or a commit); the close is then no longer held by it',
      },
      {
        when: 'a decision held the issue and no longer stands',
        do: 'send outcome withdrawn with why; it stays in history',
      },
    ],
    practice: [
      'Its author, a project admin, or the judge who recorded a verdict on the issue may.',
      'A date-only `until` lapses by itself and needs no settle; a condition holds until this.',
    ],
    example: {
      why: 'Criterion 2 passed on the live build.',
      metBy: { verdict: '2f1b7c0e-6d3a-4c58-9a1e-0b5d7e3c4a91' },
    },
    redFlag:
      'Parking an issue behind a decision whose `until` is a condition and never recording that it was met.',
    family: 'issue-work',
    audience: ['master', 'run'],
    scenarios: ['a condition decision held an issue and nobody recorded it met: ISS-1538'],
  },
  // the watch door's card rides with the settle door's (ISS-1638)
  ...WATCH_CARDS,
  // and the undo door's (ISS-1698)
  ...UNDO_CARDS,
  ...GATE_LOG_CARDS,
  ...TRACE_CARDS,
} satisfies Record<string, CapabilityCardBody>;

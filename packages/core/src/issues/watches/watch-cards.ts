// The capability card of the watch door (ISS-1638), kept beside the issue cards it is spread into.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const WATCH_CARDS = {
  'POST /api/issues/:id/watches': {
    purpose:
      'Stores a live criterion as a watch on the issue: what Forge already logs should show the expected behaviour, and never the bad pattern, by a deadline.',
    situations: [
      {
        when: 'a criterion can only be seen on live traffic, such as what a room agent says to people',
        do: 'store a watch instead of holding the close: its source, an expectedPattern, a badPattern and a deadline',
        watch: 'a source core cannot read is refused by name, never stored to stay silent',
      },
    ],
    practice: [
      'The patterns are Postgres regular expressions over the logged row text; only rows made after the watch is armed count.',
      'A bad pattern reopens the issue itself, citing the rows; the expected behaviour records a pass; nothing by the deadline is listed as unwitnessed in the owner’s daily line and blocks nothing.',
      '`GET` the same route lists each watch with its outcome and the rows it cites.',
    ],
    example: {
      source: 'support_actions',
      criterion: 2,
      expectedPattern: 'reply',
      badPattern: 'internal error',
      deadline: '2026-12-13T00:00:00Z',
    },
    redFlag: 'Holding an issue open for a live week instead of storing the criterion as a watch.',
    family: 'issue-work',
    audience: ['run', 'master'],
    scenarios: ['issues held for a live week instead of watched: ISS-1638'],
  },
} satisfies Record<string, CapabilityCardBody>;

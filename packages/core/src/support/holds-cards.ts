// The capability card of a room agent's check of what Forge holds (ISS-1693). Written from the case that
// made it: on 2026-12-08 the sid-growth master said it had no browser and no live test account, and its
// room agent relayed both to the owner as asks, while a Forge Box and two test-scope secrets were held.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';

export const HOLDS_ACT_CARDS = {
  holds: {
    purpose:
      'Names what Forge already holds for your project (test accounts, stored secrets, environments, Forge Box modes) and the door that serves each.',
    situations: [
      {
        when: 'you are about to say there is no browser, test account, key or environment, or to ask a person or the owner for one',
        do: 'check first with support.holds { thread, want }, and use the door each held item names; say it is missing only where the answer says Forge holds none of that kind',
        watch:
          'it blocks nothing and shows no value; an ask for what was held is counted for the project and day, so the check is where that count falls',
      },
    ],
    practice: [
      'Put what you lack in your own words in `want`; Forge says which kind it read it as, and a sentence that names none is told everything held.',
      'support.look signs in as a held test account on a held environment in a Forge Box: a held account and a held browser together are a look, never an ask to the owner.',
    ],
    example: {
      thread: '86aGqsokzYezYNdvF',
      want: 'a login and a browser to open the dashboard as a user',
    },
    // sid-growth, 2026-12-08: the master said it had no browser and no live test account and the room
    // agent relayed both to the owner as asks; a Forge Box and two test-scope secrets were held (ISS-1693)
    redFlag:
      'Telling the owner or a member there is no browser or test account, or asking for one, without support.holds: on 2026-12-08 a Forge Box and two test-scope secrets were held.',
    family: 'room.facts',
    audience: ['bot'],
    scenarios: ['a room agent asks the owner for a browser and a login Forge already held'],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;

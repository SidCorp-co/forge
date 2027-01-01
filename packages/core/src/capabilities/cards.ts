// The REST cards of the capability check and its count (ISS-1693), read by the master that calls them.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const CAPABILITY_REST_CARDS = {
  'POST /api/projects/:id/capabilities/check': {
    purpose:
      'Names what Forge already holds for the project (test accounts, stored secrets, environments, Forge Box modes) and the door that serves each.',
    situations: [
      {
        when: 'you are about to say there is no browser, test account, key or environment, or to ask a person for one',
        do: 'post `{ want }` in your own words first, and use the door each held item names; say it is missing only where the answer says Forge holds none of that kind or nothing named for the thing you asked, and then ask whom it names: a key the owner supplies; an account or a human step (a sign-up captcha) goes to the holder the project records, else the coordinator or the master of the project that may hold it, the owner only after',
        watch:
          'it blocks nothing and reads no value: an ask for what was held is counted for the project and day, so the check is the one place that count falls',
      },
    ],
    practice: [
      'Name `kind` (account, browser, key, environment) where you know it; left out, Forge reads it from your words and says what it read.',
      'A sentence naming no kind is told everything held: read the whole list. Who holds an account on the product or takes a human step is the project document\'s `holders` ({ kind: account|step, who, what, ask }, never a value).',
      'A key or account this project holds none of may stand in another: GET …/variables/stored-where?q=<its name> looks across every project you can read before you call it missing.',
    ],
    example: { want: 'a browser and a login to test the dashboard as a user', kind: 'account' },
    // sid-growth master and its room agent, 2026-12-08: no browser (a Forge Box exists) and no live test
    // account (two test-scope secrets exist), both relayed to the owner as asks (ISS-1693)
    redFlag:
      'Telling the owner there is no browser or test account, or asking for one, without checking what Forge holds: on 2026-12-08 a Forge Box and two test-scope secrets were held.',
    family: 'setup',
    audience: ['master', 'run'],
    scenarios: ['a master asks the owner for a browser and a test account Forge already held'],
  },
} satisfies Record<string, CapabilityCardBody>;

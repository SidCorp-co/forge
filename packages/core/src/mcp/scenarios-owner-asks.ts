// The scenarios of the owner-ask record's cards (`support/owner-ask-cards.ts`, ISS-1855, REQ-130):
// the one that made the requirement, from the owner's own words, as it happened on 2026-12-15/16.

import type { CardScenario } from '../lessons/index.js';

const SOURCE =
  'ISS-1855, 2026-12-16 (REQ-130: adminhub-api ISS-300 sat at needs_info a day after the owner ruled, the ruling relayed only into a master pane that then exited)';

export const OWNER_ASK_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'an owner’s ruling relayed into a session that then ended, so nothing carried it (adminhub-api ISS-300)',
    card: 'POST /api/projects/:id/support/owner-asks',
    source: SOURCE,
    situation: 'the owner asked an agent for something in a DM and it said yes',
    bad: 'it said yes and wrote nothing down, and the pane that held the ask exited',
    good: 'record the ask the moment it is taken, with who carries it and when it falls due',
    teaches: [/record it now/i, /writing no record/i],
  },
  {
    name: 'an ask past its due with no update shown to the owner as slipped',
    card: 'PATCH /api/projects/:id/support/owner-asks/:ask',
    source: SOURCE,
    situation: 'an ask moved on and its carrier said nothing before the due passed',
    bad: 'it said nothing, so the owner’s evening summary named the ask as slipped',
    good: 'say a word on the ask when it moves, which counts as a word so it no longer reads as slipped',
    teaches: [/counts as a word, so the ask no longer reads as slipped/i],
  },
];

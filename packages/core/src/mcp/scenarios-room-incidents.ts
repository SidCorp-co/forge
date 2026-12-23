// The scenario of the room incident card (`support/room-incident-cards.ts`, REQ-138).

import type { CardScenario } from '../lessons/index.js';

export const ROOM_INCIDENT_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'a room’s agent kept posting after a person complained about it',
    card: 'POST /api/projects/:id/support/room-incidents/:incident/word',
    source:
      'ISS-2046, 2026-12-21 (REQ-138: a room’s people complained twice and the agent posted on)',
    situation: 'a person complained about the agent and the owner has just answered the notice',
    bad: 'it went on posting in the room and nobody recorded what the owner said',
    good: 'record the owner’s words with the message he wrote them in, then post there again',
    teaches: [/record his words as he wrote them/i, /no word of the owner recorded/i],
  },
];

// The scenario of the room incident card (`support/room-incident-cards.ts`, REQ-138).

import type { CardScenario } from '../lessons/index.js';

export const ROOM_INCIDENT_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'a person complained about the agent in words no list holds',
    card: 'POST /api/projects/:id/support/room-incidents',
    source:
      'ISS-2046, 2026-12-21 (SidCRM replay: a complaint in unlisted wording and a reworded ask posted four times in 13 minutes were not read)',
    situation:
      'a person wrote that the agent is poor at its work in wording nobody listed, and the same ask went out again inside a longer status',
    bad: 'it placed the message as an ordinary one and answered, because no known phrase was in it',
    good: 'it recorded a complaint citing the message, and a question_repeated citing the first ask and its repeats',
    teaches: [
      /read the person’s meaning, not a list of phrases/i,
      /recording nothing because it does not look like/i,
    ],
  },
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

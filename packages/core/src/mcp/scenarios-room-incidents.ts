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
    name: 'a room’s agent kept posting in a stopped thread',
    card: 'POST /api/projects/:id/support/room-incidents/:incident/word',
    source:
      'ISS-2046, 2026-12-21 (REQ-138: a room’s people complained twice and the agent posted on); ISS-2138, 2026-12-24 (a stop holds its thread, never the room)',
    situation: 'an owner told the agent to stop in one thread and has just said it may go on there',
    bad: 'it went on posting in the thread and nobody recorded what the owner said',
    good: 'record their words with the message they wrote them in, then post there again',
    teaches: [/record their words as they wrote them/i, /no word recorded/i],
  },
  {
    name: 'an owner told the agent to stop in one thread',
    card: 'POST /api/projects/:id/support/room-incidents/:incident/stop',
    source:
      'ISS-2138, 2026-12-24 (REQ-138 revision 4: a complaint pauses nothing, an explicit stop holds its thread)',
    situation: 'the owner wrote “dừng” in a thread where a person had complained about the agent', // i18n-allow: the Vietnamese stop word a person says, read by meaning
    bad: 'it kept answering there, or it went silent in every thread of the room after a complaint nobody said stop on',
    good: 'it recorded the stop with the message id, posted nothing more in that thread and kept working elsewhere',
    teaches: [/record it with/i, /a complaint alone is never a stop/i],
  },
];

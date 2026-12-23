// The capability card of the owner's word on a room incident (REQ-138, ISS-2046).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const ROOM_INCIDENT_REST_CARDS = {
  'POST /api/projects/:id/support/room-incidents/:incident/word': {
    purpose:
      'Records the owner’s word on a room incident, which ends the pause in that room so its agent posts there again.',
    situations: [
      {
        when: 'a room is paused by a complaint and its owner says you may post there again',
        do: 'record his words as he wrote them in `word`, with `message` the id of the chat message he said it in; every incident standing in that room ends with it',
        watch:
          'a message no account linked to an owner wrote, or one from before the incident, is refused ROOM_INCIDENT_WORD_NOT_OWNERS, and a word with no message ROOM_INCIDENT_WORD_UNCITED',
      },
    ],
    practice: [
      'Wait for his words: the notice he got is no word from him, and a member of the room saying “go on” is not the owner.',
      'What stands, with its quotes, the posts made anyway and the word: `GET /api/projects/:id/support/room-incidents`. How the reader would read a room’s past, writing nothing: `GET …/room-incidents/replay?rid=&from=&to=`.',
    ],
    example: { word: 'Ok, go on, but keep it short.', message: 'q7XkP2mN9aB4cD8e' },
    redFlag:
      'Posting in a paused room because a day has passed, with no word of the owner recorded.',
    family: 'rooms',
    audience: ['master', 'bot'],
    scenarios: ['a room’s agent kept posting after a person complained about it'],
  },
} satisfies Record<string, CapabilityCardBody>;

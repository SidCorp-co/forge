// The capability cards of a room incident, recorded by the agent that read the room, and of the owner's word on it (REQ-138, ISS-2046).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const ROOM_INCIDENT_REST_CARDS = {
  'POST /api/projects/:id/support/room-incidents': {
    purpose:
      'Records a room incident you judged by meaning: a complaint about you, an answer given already, or your own ask repeated. Owners are told once.',
    situations: [
      {
        when: 'a person writes about you or your work what a colleague would call a complaint, in any wording: weary, sarcastic, “this one”, said to you or to someone else about you',
        do: 'record signal complaint with the id of that one message in `messages`, and post nothing more in the room',
        watch:
          'a message the agent wrote, or one that is no line of this room in its last 7 days, is refused ROOM_INCIDENT_MESSAGE_WRONG_WRITER or ROOM_INCIDENT_MESSAGE_UNKNOWN; the same message recorded twice is one incident',
      },
      {
        when: 'a person tells you they already answered what you ask, however they put it',
        do: 'record signal answer_already_given with that message id, read the thread and what they sent, and do not ask it again',
        watch: 'one message only; a person who merely answers is no incident',
      },
      {
        when: 'a post of yours asks what an earlier unanswered post of yours asked: in other words, inside a longer status, in another thread',
        do: 'record signal question_repeated with the first ask then each repeat in `messages`, oldest first, and wait on the first ask; every post you make returns your unanswered earlier posts to compare with',
        watch:
          'two ids at least, all your own posts; the first ask is the incident’s subject, so a third repeat joins the same incident',
      },
    ],
    practice: [
      'Read the person’s meaning, not a list of phrases: a complaint has no fixed wording and a repeated ask is seldom the same sentence.',
      'Judge it as you place each message: an incident recorded late is one the owner learns of late. An ordinary answer, a question or a thanks is no incident.',
      'What stands, with its quotes: `GET /api/projects/:id/support/room-incidents`. A window of a room, its lines and the incidents recorded in it, writing nothing: `GET …/room-incidents/replay?rid=&from=&to=`.',
    ],
    example: { rid: 'RoomIdOfTheBinding', signal: 'complaint', messages: ['q7XkP2mN9aB4cD8e'] },
    redFlag:
      'Reading a complaint, or the third post of one ask, and recording nothing because it does not look like an example.',
    family: 'rooms',
    audience: ['master', 'bot'],
    scenarios: ['a person complained about the agent in words no list holds'],
  },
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

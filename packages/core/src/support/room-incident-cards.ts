// The capability cards of a room incident, recorded by the agent that read the room, and of the owner's word on it (REQ-138, ISS-2046, ISS-2138).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const ROOM_INCIDENT_REST_CARDS = {
  'POST /api/projects/:id/support/room-incidents': {
    purpose:
      'Records a room incident you judged by meaning: a complaint about you, an answer given already, or your own ask repeated. Owners are told once.',
    situations: [
      {
        when: 'a person writes about you or your work what a colleague would call a complaint, in any wording: weary, sarcastic, “this one”, said to you or to someone else about you',
        do: 'record signal complaint with the id of that one message in `messages`: its thread goes into careful mode (you are told the thread’s decisions and the quote before you answer there, and say what you changed); you are not paused anywhere',
        watch:
          'a message the agent wrote, or no line of this room in its last 7 days, is refused ROOM_INCIDENT_MESSAGE_WRONG_WRITER or ROOM_INCIDENT_MESSAGE_UNKNOWN',
      },
      {
        when: 'a sharp, weary or impatient message has to be judged: a complaint about you, or people talking to each other',
        do: 'record a complaint only where it is about you or your work: a message one person writes to another, not about you or your work, is no complaint however sharp, and you record nothing for it',
        watch:
          'the owner writing “good grief, @yenph, send it here” to a colleague is none; and impatience is a complaint about you only where you are who the person waits on: a thread you never spoke in carries none',
      },
      {
        // ISS-2288 c102: #sid-catalog 12-25, a double confirmation complained of put the thread in careful mode
        when: 'a person complains that you asked to confirm what their instruction already said',
        do: 'do what the instruction said, once, and record signal answer_already_given with that message, never complaint: no thread goes into careful mode for being asked too much',
        watch:
          'an instruction from a person whose role allows the act is its agreement; asking them again is the fault they named',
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
      {
        when: 'you have recorded an incident',
        do: 'file it as this project’s feedback, quoting nobody: `POST /api/projects/:id/feedback { kind: bug, title, screen: "room <rid>", signalKey: "room-incident:<rid>:<signal>" }`; a repeat of that kind joins the one open item as an occurrence, so its count is how often it came',
        watch:
          'one signalKey per room and kind, never one per message; the person’s words stay on the incident, never in the feedback',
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
    scenarios: [
      'a person complained about the agent in words no list holds',
      'the same complaint came three times and three feedback items were filed',
      'an owner telling a colleague where to send a file was recorded as a complaint',
    ],
  },
  'POST /api/projects/:id/support/room-incidents/:incident/word': {
    purpose:
      'Records the word of an owner or of a quoted complaint’s author: it ends a stop and the careful mode on that incident’s thread, so the agent posts there again.',
    situations: [
      {
        when: 'a thread is stopped, or in careful mode after a complaint, and its owner or the person who complained says you may go on there',
        do: 'record their words as they wrote them in `word`, with `message` the id of the chat message they said it in; every incident standing in that thread ends with it, no other thread',
        watch:
          'a message written by neither an owner nor the author of a quoted message, or one from before the incident, is refused ROOM_INCIDENT_WORD_NOT_OWNERS, and a word with no message ROOM_INCIDENT_WORD_UNCITED',
      },
    ],
    practice: [
      'Wait for their words: the notice the owner got is no word from them, and a member of the room who neither owns the binding nor wrote a quoted line saying “go on” is no word.',
      'What stands, with its quotes, the posts made anyway and the word: `GET /api/projects/:id/support/room-incidents`. How the reader would read a room’s past, writing nothing: `GET …/room-incidents/replay?rid=&from=&to=`.',
    ],
    example: { word: 'Ok, go on, but keep it short.', message: 'q7XkP2mN9aB4cD8e' },
    redFlag: 'Posting in a stopped thread because a day has passed, with no word recorded.',
    family: 'rooms',
    audience: ['master', 'bot'],
    scenarios: ['a room’s agent kept posting in a stopped thread'],
  },
  'POST /api/projects/:id/support/room-incidents/:incident/settle': {
    purpose:
      'Records, with its reason, that a room incident is not about you: it leaves your brief and the room agent’s careful mode; the owners still read it.',
    situations: [
      {
        when: 'your brief carries an incident whose quotes are people talking to each other, or about someone else, in a thread you never posted in (its agentPosts empty)',
        do: 'settle it with `reason` saying what the thread shows, and post nothing there; it stops arriving in your brief',
        watch:
          'a thread where a stop was said is refused ROOM_INCIDENT_STOPPED: only the owner’s or the complainant’s word ends it; one settled already ROOM_INCIDENT_SETTLED',
      },
    ],
    practice: [
      'Read the thread before you settle: a complaint about you in words no list holds is still about you.',
      'A stop said in the thread after you settled makes the incident stand again, your reason kept on it.',
      'An incident of a room its binding no longer names leaves your brief by itself: nothing to settle.',
    ],
    example: {
      reason:
        'The two quotes are yenph and chuongld telling each other where to send a file; the agent posted nothing in this thread.',
    },
    redFlag:
      'Carrying an incident that is not about you from pass to pass, or settling one that is, to stop hearing of it.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['an incident not about the agent came back in every pass'],
  },
  'POST /api/projects/:id/support/room-incidents/:incident/stop': {
    purpose:
      'Records an explicit stop said in an incident’s thread by an owner or a quoted complaint’s author: the only hold on posting there; other threads are free.',
    situations: [
      {
        when: 'in a thread with an incident, a binding or org owner or the person whose complaint is quoted tells you to stop (\u201cd\u1eebng\u201d, \u201cstop\u201d, in any wording)',
        do: 'record it with `message` the id of that message, and post nothing more in that thread until their word is recorded',
        watch:
          'a message from anyone else is refused ROOM_INCIDENT_WORD_NOT_OWNERS, and one said in another thread ROOM_INCIDENT_STOP_WRONG_THREAD; a complaint alone is never a stop',
      },
    ],
    practice: [
      'Read the meaning, not the word: a complaint, a sigh or “this one is tiring” is no stop; an instruction to stop answering is.',
      'Settle each message of the stopped thread with support.silent and keep working in Forge on what was asked.',
    ],
    example: { message: 'q7XkP2mN9aB4cD8e', word: 'd\u1eebng' },
    redFlag:
      'Stopping in a thread, or in the whole room, because someone complained, when nobody said stop.',
    family: 'rooms',
    audience: ['master', 'bot'],
    scenarios: ['an owner told the agent to stop in one thread'],
  },
} satisfies Record<string, CapabilityCardBody>;

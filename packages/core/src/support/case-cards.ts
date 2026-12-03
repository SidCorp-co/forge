// The capability cards of a room agent's case acts (ISS-1536 phase 2, REQ-110; owner 2026-12-03: no
// more scattered posts, one place for clarifying, escalating and following up). Written from the case
// that made them: a room agent asked its master once per turn, posted "not checked yet / waiting" lines
// in the room while it waited, and the owner attached to a master's pane to answer, because no place
// held the rounds between them. One case holds them now, and the room hears only its outcome, or the
// one thing only the person can answer, in the agent's own reply. Taught here, in one short line each,
// never enforced: core refuses only what the case record's own rules refuse (`cases/rules.ts`).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { SUPPORT_CASE_WAIT_SECONDS } from '@forge/contracts/support-case';
import type { SupportAction } from './act-cards.js';

const CASE = '5d0c2c52-0f3b-4d57-9a43-0d9d2f6b6f11';

export const CASE_ACT_CARDS = {
  case_say: {
    purpose:
      'Opens a case with your master, or says in one: clarify, hand on, wait, resolve, inside Forge, never in the room.',
    situations: [
      {
        when: 'a need takes more than one ask: it needs clarifying with your master, or a decision, or a later look',
        do: 'support.case_say { title, body, waitOn: { role: master } } opens it; support.case_say { case, body } says the next message; the case carries every round',
        watch:
          'read the open cases first (support.case_read), and a new need of theirs is a new case, never a second case for the same one',
      },
      {
        when: 'only the owner can decide it',
        do: 'support.case_say { case, body, waitOn: { role: owner }, options, recommendation }: two options or more, each a label, and the one you recommend; it then waits in his Waiting-on-you list in Forge, where he answers it',
        watch:
          'asking him in the technical channel too is support.ask_owner { thread, question, case }, once for that wait; a clarify round with your master is never put to him or to the room',
      },
      {
        when: 'the case is settled',
        do: 'support.case_say { case, body, resolve: { outcome } }: the outcome in a sentence you can give the person, which your own reply then carries once',
      },
    ],
    practice: [
      'The room hears only the outcome, or the one thing only the person can answer, in your own words: never a round, never “checking”.',
      'While a case waits on a seat, only that seat’s say moves it; yours is added to the log. A refusal names the rule.',
    ],
    example: {
      title: 'CSV export drops the size column',
      body: 'A user’s export lacks the size column for products with no variants. Is it the variant join? I need the cause and whether old files are re-exported.',
      waitOn: { role: 'master' },
    },
    redFlag:
      'A “still checking” post in the room for each round the master takes, or a second case opened for the need one already holds.',
    family: 'room.hand-on',
    audience: ['bot'],
    scenarios: ['a room agent posted each round of a master’s check into the user’s thread'],
  },
  case_read: {
    purpose: 'Reads a case with its messages, or lists the project’s open cases.',
    situations: [
      {
        when: 'a person writes about a need a case may already hold, or you come back to one',
        do: 'support.case_read {} lists the open cases; support.case_read { case, after } reads one, the messages past after',
      },
    ],
    practice: [
      'Read what the master said before you ask it again; the log is the whole of the need.',
    ],
    example: { case: CASE, after: 2 },
    redFlag: 'Asking the master again for what its message in the case already answered.',
    family: 'room.hand-on',
    audience: ['bot'],
    scenarios: ['a room agent asked the master again for what the case already held'],
  },
  case_wait: {
    purpose: `Holds until another seat speaks in a case, or ${SUPPORT_CASE_WAIT_SECONDS} seconds pass.`,
    situations: [
      {
        when: 'you said your part and the person waits on this turn for the master’s answer',
        do: 'support.case_wait { case, after }: after the last message number you read; it returns the messages past it, or timedOut',
      },
    ],
    practice: [
      'On timedOut the case still waits: wait again once, or end your turn and read the case in the next one.',
    ],
    example: { case: CASE, after: 3 },
    redFlag: 'Polling case_read in a loop, or posting a line to the room for each wait that ended.',
    family: 'room.hand-on',
    audience: ['bot'],
    scenarios: ['a room agent polled the case and posted a line for each wait'],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;

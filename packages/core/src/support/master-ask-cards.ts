// The capability card of a room session's direct question to a project's master (ISS-1678, REQ-121 BC-3).
// Taught here, never enforced: core refuses only a room that is no session room or a project its session
// does not serve (`master-ask-act.ts`). The ask is for a read of a project fact; a need to be worked
// with the master and the owner, or a change, stays a case.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';

export const MASTER_ASK_ACT_CARDS = {
  master_ask: {
    purpose:
      'Asks a project’s master one fact it holds, directly: no case and no issue is opened for a read, and its answer is your next turn of the thread.',
    situations: [
      {
        when: 'a person asks for a fact only a project’s master knows (what is live, where a work stands, what the code or the record says)',
        do: 'support.master_ask { project, thread, question }, then end the turn with nothing posted; when the master’s facts arrive as the thread’s next turn, tell the person once, in your own words, what the check showed',
        watch:
          'the project is one this room’s session serves; never guess an answer and hand it over afterwards, and never open a case for a read',
      },
      {
        when: 'a technical question or an alert arrives for a project (a machine down, a disk full, an error someone reports)',
        do: 'support.master_ask { project, thread, question } before you ask any person: the master checks it against the project’s server catalogue and answers with the finding, a named decision or a named missing permission',
        watch:
          'ask a person only for the decision or the permission the master’s answer names; never “who should check”, and never ask the project’s owner about a machine the master’s answer places on another project',
      },
    ],
    practice: [
      'Ask one question per fact, naming the thread the person asked in: the master hands its answer to that thread.',
      'Say nothing in the room while it is asked; a “checking” line is a post the person did not need. Where the facts say the master could not know, say so plainly.',
    ],
    example: {
      project: 'sid-desk',
      thread: '8f3k2',
      question: 'Which version of the export is live, and does it include the size column?',
    },
    redFlag:
      'A guessed answer posted first and the master asked afterwards, or a case opened for a fact a read would answer.',
    family: 'room.hand-on',
    audience: ['bot'],
    scenarios: [
      'a room agent guessed a project fact and handed the person over to the master afterwards',
      'a room agent opened a case for a plain read',
    ],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;

// The scenarios of the case doors (ISS-1536 phase 2, `support/case-cards.ts`, `product-door/cases-tool.ts`).
// The doors are new, so no call to them is on record yet; each scenario is the situation the issue
// recorded (the owner's brief of 2026-12-03 and ISS-1535's measure of what the room agents posted),
// with the good use the card teaches.

import type { CardScenario } from '../lessons/index.js';

const ISSUE =
  'ISS-1536, 2026-12-03 (the owner: a master has no conversation door to the outside, so every hop is a fresh message and a person attaches to panes)';

export const CASE_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'a room agent posted each round of a master’s check into the user’s thread',
    card: 'support.case_say',
    source: `${ISSUE}; ISS-1535, 2026-12-03: the room agents posted “not checked yet / waiting” lines and a correction beside each, 306 turns in 48 hours`,
    situation:
      'A user’s need takes the master several rounds: a clarification, then a decision of the owner',
    bad: 'each round became a post in the user’s thread, and the owner attached to the master’s pane to answer',
    good: 'open one case with the master, carry every round and the owner’s decision inside it, and tell the person once, in your own reply, what it came to',
    teaches: [
      /case_say \{ title, body, [^}]*waitOn/,
      /the case carries every round/i,
      /The room hears only the outcome/i,
    ],
  },
  {
    name: 'a room agent asked the master again for what the case already held',
    card: 'support.case_read',
    source: `${ISSUE}; ISS-1485, AdminHub, 2026-11-28: the room agent asked its master for what it had already been told`,
    situation: 'A person writes again about a need the master answered inside a case an hour ago',
    bad: 'the agent asked the master the same question and posted that it was checking',
    good: 'read the open cases, find the one that holds the need and answer from the master’s message in it',
    teaches: [
      /case_read \{\} lists the open cases/,
      /Read what the master said before you ask it again/i,
    ],
  },
  {
    name: 'a room agent polled the case and posted a line for each wait',
    card: 'support.case_wait',
    source: `${ISSUE}: the room agent held no way to wait for an answer, so it posted a line each time it looked`,
    situation: 'The agent said its part, and the person waits on this turn for the master’s answer',
    bad: 'the agent read the case again and again and posted “still waiting” in the room',
    good: 'hold on case_wait with the last message number read, then answer from what came, or end the turn when it timed out',
    teaches: [/case_wait \{ case, after \}/, /On timedOut the case still waits/i],
  },
  {
    name: 'a room agent guessed a project fact and handed the person over to the master afterwards',
    card: 'support.master_ask',
    source:
      'ISS-1678, 2026-12-08 (REQ-121: rooms answer through per-turn injection and give worse answers than a plain session; a project fact is asked of its master directly, never guessed first)',
    situation: 'A person asks which version of a project is live, a fact only its master holds',
    bad: 'the agent guessed a version, posted it, and then opened a case so the master could correct it',
    good: 'ask the master the one fact, end the turn with nothing posted, and tell the person once when its facts arrive as the next turn',
    teaches: [/master_ask \{ project, thread, question \}/, /never open a case for a read/i],
  },
  {
    name: 'a room agent opened a case for a plain read',
    card: 'support.master_ask',
    source: 'ISS-1678, 2026-12-08 (REQ-121: no case or issue is opened for a read)',
    situation: 'A person asks what an export contains, and the room session needs one fact',
    bad: 'the agent opened a case with a title and a wait on the master for a single read',
    good: 'ask the master directly, one question for the one fact, naming the thread',
    teaches: [/one question per fact/i, /never open a case for a read/i],
  },
  {
    name: 'a room agent promised a fix and filed no order, so the work was lost when its session changed',
    card: 'support.work_order',
    source:
      'ISS-1785, 2026-12-15 (REQ-128: the 2026-12-12 hotfix lived only in a coordinator’s relay and was dropped when a session changed)',
    situation: 'A member of a delegated room asks for a fix to be shipped to dev',
    bad: 'the agent said it would be done, filed nothing, and the work vanished with its session',
    good: 'order the work citing the member’s message, end the turn with nothing posted, and tell the member once when the result arrives as the next turn',
    teaches: [
      /work_order \{ project, thread, message, work/,
      /ordering from the same message returns the order already held/i,
    ],
  },
  {
    name: 'an owner attached to a master pane to answer a case (list)',
    card: 'cases.list',
    source: `${ISSUE}: the owner, translated: he has to attach straight to hphome’s master session to interact`,
    situation: 'The owner wants to know what waits on him, and has no list of it',
    good: 'list the project’s cases waiting on the owner and read one',
    teaches: [/list with waitingOn set to your seat/i],
  },
  {
    name: 'an owner attached to a master pane to answer a case (read)',
    card: 'cases.read',
    source: `${ISSUE}: the owner read a master’s question in its pane`,
    situation: 'A case waits on the owner with options and a recommendation',
    good: 'read the case, its log carries the options and the recommendation',
    teaches: [/after keeps only the messages past the number you last saw/i],
  },
  {
    name: 'an owner attached to a master pane to answer a case (open)',
    card: 'cases.open',
    source: `${ISSUE}: a master that needed the room agent’s word relayed it through a one-shot ask`,
    situation: 'A master needs the room agent to clarify what a user meant',
    good: 'open a case as the master with the room agent seated and waited on',
    teaches: [/open it as master or owner with the first message/i],
  },
  {
    name: 'an owner attached to a master pane to answer a case (say)',
    card: 'cases.say',
    source: `${ISSUE}: the owner answered a master by attaching to its pane`,
    situation: 'A case waits on the owner and he has decided',
    good: 'say as the owner in the case; the master reads it as the next message',
    teaches: [/say as your seat/i, /Only the seat the case waits on moves it/i],
  },
  {
    name: 'an owner attached to a master pane to answer a case (join)',
    card: 'cases.join',
    source: `${ISSUE}: a case crosses into another project, whose master read none of it`,
    situation: 'The work of a case needs another project’s master',
    good: 'seat that project’s master on the case, then wait on it',
    teaches: [/join the seat as a seat already on the case/i],
  },
];

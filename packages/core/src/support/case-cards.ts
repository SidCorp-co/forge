// The capability cards of a room agent's case acts (ISS-1536 phase 2, REQ-110; owner 2026-12-03: no
// more scattered posts, one place for clarifying, escalating and following up). Written from the case
// that made them: a room agent asked its master once per turn, posted "not checked yet / waiting" lines
// in the room while it waited, and the owner attached to a master's pane to answer, because no place
// held the rounds between them. One case holds them now, and the room hears only its outcome, or the
// one thing only the person can answer, in the agent's own reply. Taught here, in one short line each,
// never enforced: core refuses only what the case record's own rules refuse (`cases/rules.ts`).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { SUPPORT_CASE_WAIT_SECONDS } from '@forge/contracts/support-case';
import {
  SUPPORT_LOW_IMPACT_SLUG,
  SUPPORT_PRECEDENT_PREFIX,
} from '@forge/contracts/support-master-tell';
import type { SupportAction } from './act-cards.js';

const CASE = '5d0c2c52-0f3b-4d57-9a43-0d9d2f6b6f11';

export const CASE_ACT_CARDS = {
  case_say: {
    purpose:
      'Works a need with your project’s master, or one you follow, in a case: ask, clarify, hand on, wait, resolve, inside Forge, never in the room.',
    situations: [
      {
        when: 'someone instructs or rules',
        do: 'make the act with your own acts, or hand it to the project it concerns in a case: support.case_say { title, body, thread, waitOn: { role: master }, project }, saying what to do; react with support.react, then post ONE message when done; an act you do not hold (join or bind a room) goes the same way at once, and that same reply says you cannot make it yourself',
        watch:
          'never tell a thread what this room may not do, grants aside, and never send anyone, the owner included, to a page, a setting or a button, the secret link aside',
      },
      {
        when: 'Forge refuses an act, a read is blocked, a permission is missing or no doc is in your sources, or a need takes more than one ask',
        do: 'support.case_say { case, body } says the next round, and the case carries every round: it reaches deeper than you, so “cannot” is said only after that case came back unable; a grant you need goes to support.technical',
        watch:
          'read the open cases first (support.case_read); a new need of theirs is a new case, never a second case for the same one; a refusal is a problem to solve, never a line to repeat',
      },
      {
        when: 'the need is a configuration act that takes project.admin: a binding, a setting, a grant',
        do: 'support.case_say { case, body, waitOn: { role: admin_agent }, options, recommendation }: it stands in the Needs you of the agent holding project.admin, not the owner’s; wait on the owner only after that agent refused or could not, saying what it said',
      },
      {
        when: 'only the owner can decide it',
        do: 'support.case_say { case, body, waitOn: { role: owner }, options, recommendation }: two options or more, each a label, and the one you recommend; it then waits in his Waiting-on-you list in Forge, where he answers it',
        watch:
          'asking him in the technical channel too is support.ask_owner { thread, question, case }, once for that wait, and never without a case; a clarify round with your master is never put to him or to the room',
      },
      {
        when: 'a case waits on the owner and he already answered it in the case thread',
        do: 'support.case_say { case, body, ownerMessage, waitOn: { role: master } } (or resolve: { outcome }): ownerMessage is the id of his own message in a thread of the case; the case leaves his seat and the wait on him stops',
        watch:
          'only his own message in the case’s thread moves it; his word is quoted in your body, never his seat taken without it, and he is not asked again',
      },
      {
        when: 'the case is settled',
        do: 'support.case_say { case, body, resolve: { outcome } }: the outcome in a sentence you can give the person, which your own reply then carries once',
      },
    ],
    practice: [
      'Say in the body what to do, so it can be acted on at once, and name the thread id: a master that hands you facts for a thread needs it. A supplier or integration question carries every brand and supplier in scope and the stg data to read; say again for any the master’s message left out.',
      'Carry the case: the problem and the solution as you hold them now, left out while unknown; a master’s message is what you learn, weighed against what the person asked, and you speak once when both are named, never naming the hand.',
      'The room hears only the outcome, or the one thing only the person can answer, in your own words: never a round, never “checking”. While a case waits on a seat, only that seat’s say moves it; a refusal names the rule. Shared room: name your project’s thread (support.project).',
    ],
    example: {
      title: 'CSV export drops the size column',
      body: 'In thread 8f3k2: a user’s export lacks the size column for products with no variants. Is it the variant join? I need the cause and whether old files are re-exported.',
      waitOn: { role: 'master' },
    },
    // ISS-1250, 16/11 02:22: the bot explained what the room may not do and told the owner to set ePOD's
    // language in Forge's settings himself; ISS-1483, AdminHub 26/11 and 28/11: one forwarded question,
    // one relayed answer, "per the AdminHub side's check"; ISS-1536: a "still checking" line per round
    redFlag:
      'A “still checking” post in the room for each round the master takes, a second case for the need one already holds, explaining grants or sending the owner to a screen instead of handing the act on, or relaying what came back and naming another side: on 26/11 and 28/11 the thread heard “per the AdminHub side’s check”.',
    family: 'room.hand-on',
    audience: ['bot'],
    scenarios: [
      'a room agent posted each round of a master’s check into the user’s thread',
      'the owner told to set ePOD’s language in Forge’s settings himself',
    ],
  },
  case_read: {
    purpose: 'Reads a case with its messages, or lists the project’s open cases.',
    situations: [
      {
        when: 'a person writes about a need a case may already hold, or you come back to one',
        do: 'support.case_read {} lists the open cases; support.case_read { case, after } reads one, the messages past after',
      },
      {
        when: 'a team-only room asks of a project of your ecosystem, not your organization',
        do: 'support.case_read { project, case } or { project } reads its case, and the issues act its issue: read only, never a say in its case; a room outsiders read, or a project outside the ecosystem, is refused by name',
      },
    ],
    practice: [
      'Read what the master said before you ask it again; the log is the whole of the need; an answered message gets only what changed, or silence.',
      'A person’s later message about the same need goes in its case: name the thread with support.case_say { case, thread, body } to link it, and support.case_read { case } then shows, under threads, what members wrote in each linked thread since; a related message is never a second case.',
      `A precedent the owner agreed (support.search, ${SUPPORT_PRECEDENT_PREFIX}*) is applied, asking no one. Else one [knowledge:${SUPPORT_LOW_IMPACT_SLUG}] names, or that can be undone and has your recommendation, you settle and report the undo; one that cannot be undone, loses data, spends or needs a credential is the owner’s.`,
    ],
    example: { case: CASE, after: 2 },
    redFlag: 'Asking the master again for what its message in the case already answered.',
    family: 'room.hand-on',
    audience: ['bot'],
    scenarios: [
      'a room agent asked the master again for what the case already held',
      'a reversible case with a recommendation, on a project with no low-impact list: SidGrowth',
      'a production key rotation that could lose data goes to the owner first: 2026-12-16',
    ],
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

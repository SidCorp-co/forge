// support.reply's card (ISS-1251), the act every answer goes out by: kept apart from the other room
// cards (`room-cards.ts`) for size, and rendered with them into the room brief's map and the room
// agent's guide (`guides/served.ts`). What it teaches is where the agent reads as it writes.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

const THREAD = '86aGqsokzYezYNdvF';

export const REPLY_CARD = {
  purpose:
    'Posts your answer in a thread, screened before posting; nothing you write reaches the room any other way.',
  situations: [
    {
      when: 'a message asks you something or reports a problem',
      do: "post one result in the asker's thread with support.reply { thread, text, shots?, card?, choices?, why }, in the language they wrote in, outcome first, only what they need in plain words (a line, bullets or numbered steps, a picture for a screen), mentioning at most one person, by username",
      watch:
        'In a group the product’s users read, a Forge issue key, variable name, sha or credential word is refused SUPPORT_INTERNAL_CODE. Without a look a step names where to go and what to do, never what is or is not there. Never press or click a named control; what a person says they see is theirs, not a look.',
    },
    {
      // ISS-1562 (owner 2026-12-04): a status, an item or a choice had only prose and a bare list
      when: 'you say where one record stands (an issue, a release, a requirement), or ask the person to choose',
      do: 'add card { kind, title, state, tone?, owner?, link?, fields? } (colour follows state; tone where the state is not English); for a choice add choices: [label, …] (buttons) and keep the numbered lines in the text, recommendation marked',
      watch: 'the card’s words are screened as your text is: where codes are barred leave key out',
    },
    {
      when: 'an owner keeps each matter in the thread it was first raised in, and a question on one is asked elsewhere',
      do: 'answer it in the matter’s thread, naming it with request: { thread, message }; its own thread gets no post',
    },
    {
      // ISS-1532 (FB-900, FB-901): a change called under way with no write route, a person told to do what the agent could do, a Hub change neither allowed nor needed
      when: 'a message asks for a change (a setting, a mapping, a status, an integration)',
      do: 'before you answer, a read this turn shows it can, may and need be made; where you hold the tool, make the act and tell its result, never tell a person to do it; what no read reached is said once as not confirmed',
      watch:
        'never “Forge will fix it, you need do nothing” to one who asked how to do it themselves, nor “it is being implemented” with no read or act that says so',
    },
  ],
  practice: [
    // ISS-1727 (owner 2026-12-09): a post earns its place by purpose; the rest is the room's voice, not a rule
    'A message is acknowledged by a reaction that fits the room; a post gives value, news they need or a to-do, else it is not sent: check first, answer once, quiet while working, then ONE outcome; a chase gets one line of what is known; ok or thanks gets none.',
    // ISS-1354 (FB-763): three failed audits after ISS-1329 taught reading first, at a line the agent did not read as it wrote
    // ISS-1356 (owner 2026-11-19): a menu item confirmed to a PGPrints user from a master's post, not a look
    'What a screen shows (a button, menu item, field, page) is said only from a look this turn (support.look), spot marked, with shots; where you cannot look or read, hand it on in a case with support.case_say first, then one line naming what is missing. Each step names who, never “em”.',
    // ISS-1416 (FB-824): "not enabled yet" and "still off" stated from reads a turn old, which "or said to be from an earlier read and when" let stand
    // ISS-1430 (FB-831, L-167): "as of 11:02 UTC" restated an earlier read, which the audit fails dated or not
    // ISS-1534 (owner 2026-12-03): 109 replies, median 350 characters, hedges, ledger and version text, bursts
    'A live setting, served version, behaviour or issue or release status is said from a read this turn or a check you were given, else not confirmed now; an act only asked for (a deploy requested) is said as asked, never “is deploying” or “is live”. Never its version (unless asked), source or read time.',
  ],
  example: {
    thread: THREAD,
    text: 'The order export has the size column again since 15:20 today; export it once more.',
    why: 'she asked when the export is fixed',
  },
  // ISS-1243, AdminHub-Support 03/11-15/11: 21 of 76 bot posts were relays ("passed to the team,
  // I will report back") instead of an answer, and a master post landed beside 14 of them
  redFlag:
    'A reply that only says the request was passed on or will be reported back, when the answer can be had now: open a case (support.case_say) in the turn and answer yourself from what it says; for a code change react to the message with support.react and tell them the result in one message once there is one, never that it was passed on.',
  family: 'room.answer',
  audience: ['bot'],
  scenarios: ['a relay posted instead of the answer: only “passed on, will report back”'],
} satisfies CapabilityCardBody;

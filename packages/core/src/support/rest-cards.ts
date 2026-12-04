// The capability cards of the support doors a project's master or run calls over REST (ISS-1251),
// beside their routes (`routes.ts`, `master-ask-routes.ts`, `channel-routes.ts`, `run-reads.ts`),
// keyed by the door as the published contract lists it and built into the door catalog by
// `mcp/rest-cards.ts`. A room
// session's own acts are forge_support's (`act-cards.ts`), so their REST twins carry no card here.
// Written from the dispatch guide's account of telling a room what came of it, and from the calls
// these doors took on forge between 2026-10-17 and 2026-11-16.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const SUPPORT_REST_CARDS = {
  'POST /api/projects/:id/support/master-posts': {
    purpose:
      'Posts a named report (a release line, a check, the daily review) in a room only the team reads, as the room’s bot, in the master’s own words.',
    situations: [
      {
        when: 'a room should hear a result, an answer or a need of the owner’s',
        do: 'hand its bot the facts with `POST …/master-tells` (a need of the owner’s: `POST …/technical-needs`): the room’s agent is the one voice and tells it in one post',
        watch:
          'words naming no `report` are refused SUPPORT_MASTER_POST_NOT_A_REPORT in any room, and a room its users read refuses even a report: SUPPORT_MASTER_POST_USERS_ROOM',
      },
      {
        when: 'you name no thread',
        do: 'it lands in your project’s own thread of an operations room, or the report thread of any other room the team reads; a users’ room refuses it. The answer’s `thread` and `landedIn` say where it went',
        watch:
          'no master post goes at a room’s top level, where reports bury the room’s own talk (ISS-1224)',
      },
      {
        when: 'a release you watched go live is to be told in the project’s thread',
        do: 'hand its page’s `card` to the room’s bot with `POST …/master-tells`: the lines as facts, `attachments: card.attachments`',
        watch:
          'the cover and shots are the judges’ marks; pick no file of your own; a post naming `attachments` here is refused SUPPORT_MASTER_POST_FILE',
      },
      {
        when: 'a release line, a release check or other report goes in a team room’s thread',
        do: 'name it with `report`: it updates only your own earlier post of that report',
        watch: 'without `report` the post is refused: a master answers no one in a room',
      },
      {
        when: 'your post landed in the wrong thread',
        do: '`DELETE /api/projects/:id/support/master-posts/:messageId` by the messageId it answered, within its edit window, then post it where it belongs',
      },
    ],
    practice: [
      'Read the thread first (`GET …/master-posts/threads/:thread`): post nothing the room agent or another master already said.',
      'A report goes in the room’s report thread: name the room’s `reportThread` from the rooms read as `thread`, never an asker’s thread.',
    ],
    example: {
      text: 'The reorder fix is live in 1.31.1: a reorder right after checkout now shows this order.',
      report: 'release 1.31.1',
      rid: 'GENERAL',
      thread: 'q7XkP2mN9aB4cD8e',
    },
    // FB-832 (adminhub-api's master, 2026-11-23): a post naming no thread landed beside an ask, the
    // card saying neither where it would go nor how to take it back (ISS-1433)
    // forge, 2026-10-17..11-16: 13 of 29 posts refused, among them top-level posts in a users' room
    // (SUPPORT_POST_NEEDS_THREAD) and a second telling of one result (SUPPORT_MASTER_POST_ALREADY_TOLD)
    redFlag:
      'Posting words in a room beside its agent, or at a users’ room’s top level, or telling a thread a result it was already told.',
    family: 'rooms',
    audience: ['master'],
    scenarios: [
      'the ePOD release posts told in the asker’s thread once checked live',
      'a post naming no thread landed in the project’s thread beside a room agent’s ask (FB-832)',
    ],
  },
  'POST /api/projects/:id/support/technical-needs': {
    purpose:
      'Hands the agent of its project’s technical thread a need the master holds (a grant, an approval, a finding, an ask); the agent puts it to the owner.',
    situations: [
      {
        when: 'a task the owner gave you needs a grant or an approval you do not hold',
        do: 'hand it here as facts: what you need, why and what you recommend; the thread’s agent puts it to the owner in one post of its own and carries his reply back to you; react to the asker’s message with support.react, and tell its thread once, when the answer is in',
        watch:
          'a room post saying you lack it is refused SUPPORT_PERMISSION_TALK; support.technical is a room session’s door, refused to you',
      },
    ],
    practice: [
      'Write facts for the agent, never the sentence the owner should read: it says it in his language and its own words.',
      'The reply comes back through the agent; post nothing beside it. A direct-message channel has no thread to hand facts to, and is refused SUPPORT_TECHNICAL_CHANNEL_NOT_A_THREAD.',
    ],
    example: {
      need: 'permission',
      text: 'I need read access to the production logs for the outage the owner asked me to look into; I recommend a read-only grant for a day.',
    },
    // FB-813 (sid-desk master, 2026-11-22T03:11Z): support.technical refused it
    // SUPPORT_NOT_THE_ROOM_SESSION and master-posts refused SUPPORT_PERMISSION_TALK pointing back there
    redFlag:
      'Telling a room thread you lack a grant, writing the owner’s sentence yourself, or calling support.technical, which no master’s credential passes.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a master needing a grant sent between two doors that refuse it (FB-813)'],
  },
  'PATCH /api/projects/:id/support/master-posts/:messageId': {
    purpose: 'Replaces the words of a post you made in a room, within its edit window.',
    situations: [
      {
        when: 'a post you made minutes ago says something wrong',
        do: 'send its corrected text under the messageId the post answered',
      },
    ],
    practice: ['Past the edit window (SUPPORT_POST_EDIT_WINDOW_PASSED) post a correction instead.'],
    example: { text: 'The reorder fix is live in 1.31.2, not 1.31.1.' },
    // forge: its one call was refused; the door refuses another account's post (SUPPORT_POST_NOT_YOURS)
    redFlag:
      'Editing a post past its window or one that is not yours, where a correction post is the act.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a room post corrected that was not the master’s: SUPPORT_POST_NOT_YOURS'],
  },
  'DELETE /api/projects/:id/support/master-posts/:messageId': {
    purpose: 'Removes a post you made in a room, with its images, within its edit window.',
    situations: [
      {
        when: 'you posted in the wrong room or thread minutes ago',
        do: 'delete it by the messageId the post answered, then post it where it belongs',
      },
    ],
    practice: ['It is recorded on the room with who and when.'],
    example: {},
    // forge: its one call named a message the room held no master post as (SUPPORT_POST_UNKNOWN)
    redFlag: 'Deleting by a chat message id that is not one of your posts’ ids.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a room post deleted by a chat id no master post held: SUPPORT_POST_UNKNOWN'],
  },
  'POST /api/projects/:id/support/master-asks/:askId/answer': {
    purpose: 'Answers a room agent’s ask while a person waits in its thread.',
    situations: [
      {
        when: 'your pass names a room agent’s ask (ask_master) waiting on you',
        do: 'answer it before any other work, from what you know or can read now: what you checked, what you did not, the problem and a solution as far as you can name them',
        watch:
          'the agent holds a case (problem, solution, round) and asks again until both are named; never write the person’s sentence',
      },
    ],
    practice: [
      'The answer goes back into the agent’s session, which tells the person in its own voice: never post beside it.',
      // ISS-1553 (FB-906, L-70 of adminhub-api): a supplier's scope said from one of two brands, a missing account said on stg with no read of its data
      'Before you state what a supplier or an integration covers, or that a configuration is missing, read every brand and supplier in scope and the stg data with reads of this turn, and name each read in the answer. A wrong or partial answer is corrected on the same ask with the follow-up door.',
      'Your answer is facts and a proposal for the agent. Where the case is not yet solved, say what is open; a script for the agent to say, or a question for it to put to the person, is the agent’s to write.',
    ],
    example: { answer: 'ISS-640 carries the fix; it ships in tonight’s release.' },
    // the door refuses an ask already answered (SUPPORT_MASTER_ASK_ANSWERED); the dispatch guide
    // teaches it because masters had posted in the thread beside the agent
    redFlag:
      'Posting your answer in the room yourself beside the agent that asked, or writing it as a script for the person (“say exactly this and ask her…”): on 28/11 the agent posted such facts nearly verbatim, and answered a different question than the one asked.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a room agent’s ask answered first while a person waits in its thread'],
  },
  'POST /api/projects/:id/support/master-asks/:askId/follow-up': {
    purpose:
      'Corrects or adds to the answer you gave a room agent’s ask; the same agent is handed it beside the first answer.',
    situations: [
      {
        when: 'an answer you already gave proved wrong or partial (a scope read from one of two brands, a setup said missing without a read of its data)',
        do: 'send the corrected answer on the same ask: what changed, what you read this time (every brand and supplier in scope, the stg data) and what you did not',
        watch:
          'a post in the room is refused for a users’ room, and a second answer on the answer door is refused SUPPORT_MASTER_ASK_ANSWERED',
      },
    ],
    practice: [
      'The agent weighs it against what it told the person and says only what it changes, once; never write the correction for the person.',
      'An ask still waiting takes its first answer on the answer door: this door is refused SUPPORT_MASTER_ASK_NOT_ANSWERED.',
    ],
    example: {
      answer:
        'Read on both brands and on stg: the supplier is attached on Brand A, and on Brand B it is not attached to a service, so the sync does not reach Brand B.',
    },
    // ISS-1553 (FB-906, L-70 of adminhub-api): the answered ask could not be corrected, so a correction post was owed
    redFlag:
      'Leaving a wrong answer standing, or correcting it by posting in the room beside the agent, because the answer door refused a second answer.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a master’s answer corrected on the same ask after it proved partial'],
  },
  'POST /api/projects/:id/support/master-tells': {
    purpose:
      'Hands a room’s bot plain facts for a thread; the bot tells the room in its own words and language.',
    situations: [
      {
        when: 'a result, a check or a release should reach people in a room its product’s users read',
        do: 'name the asker’s thread and write the facts for the bot: what changed, where it runs, what to check again',
        watch:
          'never write the sentence the room should read; the bot restates it with no keys or shas',
      },
      {
        when: 'a person should get a file, images or a PDF that a Forge upload already holds, in their thread',
        do: 'name each upload in `attachments` (`{ target: issue | comment | session, attachmentId }`, at most four) beside the facts: the room’s agent posts them in the thread and says what they show',
        watch:
          'master-posts carries no file: it is refused SUPPORT_MASTER_POST_FILE; attach the file to the issue first',
      },
      {
        when: 'the thread is refused SUPPORT_THREAD_UNKNOWN: the chat server holds no such thread in that room',
        do: 'hand nothing and post nothing: check the thread id and rid; a thread no member wrote in takes the facts and the agent opens its turn there',
        watch:
          'there is no route that puts your words in a users’ room instead; a file goes in `attachments` here, and the agent posts it',
      },
    ],
    practice: [
      'Read the thread first (`GET …/master-posts/threads/:thread`): hand over only what the bot did not already tell.',
      'master-posts stays only for a named report (a release check, the daily review) in a room the team reads; a need of the owner’s hands over the same way, by `POST …/technical-needs`.',
      'Attach a file to its issue first and name its id in `attachments`; a box path, file:// or localhost link in the facts is refused SUPPORT_INTERNAL_CODE, so link the record on the web base.',
    ],
    example: {
      thread: 'q7XkP2mN9aB4cD8e',
      attachments: [{ target: 'issue', attachmentId: '5b1f2a9e-3c4d-4e6f-8a7b-9c0d1e2f3a4b' }],
      facts:
        'The print fix is live for every site since this morning; the asker should print again.',
    },
    // FB-866 (SidPeak, 2026-11-25): a master's own English report with shas, issue keys and tool
    // words reached a users' thread as the bot's post, and the master had no way to hand the bot facts
    redFlag:
      'Posting your own report into a room its users read, or writing the facts as a message for the room.',
    family: 'rooms',
    audience: ['master'],
    scenarios: [
      'a master hands the room’s bot facts, never the words for a users’ room: FB-866',
      'a master’s PDF for a room goes through its agent, never a post of its own (ISS-1568)',
    ],
  },
  'PUT /api/projects/:id/support/rooms/:roomId/report-thread': {
    purpose: 'Names the thread a room’s reports go to, for a person’s own report thread.',
    situations: [
      {
        when: 'a person asks that reports about their work go to a thread of their own',
        do: 'name that thread’s first message id for the room',
      },
    ],
    practice: ['The room is named by its Forge room id from the rooms read, never its chat rid.'],
    example: { thread: 'q7XkP2mN9aB4cD8e' },
    // forge: its one call named a room this project holds no room as
    redFlag: 'Naming the room by its chat rid, which the door answers as not found.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a report thread named by a room this project does not hold'],
  },
  'PUT /api/projects/:id/support/channels/:rid/members/:username': {
    purpose: 'Confirms a channel member’s roles, so the room agent knows who decides what.',
    situations: [
      {
        when: 'a person confirms who in a channel is product, technical or maintenance',
        do: 'write the member’s roles, and askFor where they are the one to ask about a matter',
      },
    ],
    practice: ['A room agent records a member through its own act (support.member), not here.'],
    example: { roles: ['product'], askFor: 'what the storefront offers' },
    // forge: the steward's one call was refused; a member the room's own record holds is
    // confirmed by its source (SUPPORT_MEMBER_SOURCE)
    redFlag: 'An agent confirming roles a person did not state, through the channel page’s door.',
    family: 'rooms',
    audience: ['person'],
    scenarios: ['the steward confirming a member the room’s record held: SUPPORT_MEMBER_SOURCE'],
  },
  'PUT /api/projects/:id/support/channels/:rid/switch': {
    purpose: 'Plans a group’s switch from the bot outside Forge to the project’s channel agent.',
    situations: [
      {
        when: 'a person moves a group from its outside bot to the channel agent',
        do: 'plan the outside bot’s account, the duties the agent must pass and what it waits on',
      },
    ],
    practice: ['It takes project admin: a person plans, passes each duty and applies it.'],
    example: {
      outsideBot: { userId: 'orbit-babo' },
      duties: [{ key: 'reorder', text: 'Answers a reorder question with the order’s code.' }],
    },
    // forge: the steward's one call was forbidden; the switch is a person's act (REQ-77 BC-16)
    redFlag:
      'An agent planning or applying a group’s switch itself: forbidden, it is a person’s act.',
    family: 'rooms',
    audience: ['person'],
    scenarios: ['the steward planning a group’s switch, forbidden'],
  },
  'POST /api/projects/:id/support/channels/:rid/switch/apply': {
    purpose: 'Applies a planned switch once every duty passed, moving the group to the agent.',
    situations: [
      {
        when: 'a person passed every duty of a planned switch',
        do: 'apply it; the outside bot leaves the group and the agent answers it',
      },
    ],
    practice: [
      'A switch waiting on another group’s switch or the owner’s word is refused until it holds.',
    ],
    example: {},
    // forge: the steward's one call was forbidden
    redFlag: 'An agent applying a switch a person has not passed: forbidden, it is a person’s act.',
    family: 'rooms',
    audience: ['person'],
    scenarios: ['the steward applying a group’s switch, forbidden: REQ-77 BC-16'],
  },
  'POST /api/projects/:id/support/channels/:rid/switch/outside-stopped': {
    purpose: 'Records that the outside process answering as the binding’s own account is stopped.',
    situations: [
      {
        when: 'an outside bot shares the channel agent’s chat account and its process was stopped',
        do: 'record it with a note of how it was stopped, so the switch can move the group',
      },
    ],
    practice: ['Only where the outside bot is the binding’s own account: nobody is removed then.'],
    example: { note: 'Stopped the orbit-babo container on the ops box at 09:10.' },
    // forge: the steward's one call was forbidden; it is an operator's record
    redFlag: 'Recording the process stopped before anyone stopped it.',
    family: 'rooms',
    audience: ['person'],
    scenarios: ['the steward recording an outside bot stopped, forbidden'],
  },
  // run-reads.ts (ISS-707): a run read production through whatever credential its box held
  'POST /api/projects/:id/ops-reads/:name': {
    purpose:
      'Runs a production read the project declares, for the run you are, and keeps it on your issue.',
    situations: [
      {
        when: 'the issue you work needs production logs or data to find or prove its cause',
        do: 'run a read the project declares by its name, with your run’s id as run and its parameters as args',
      },
    ],
    practice: [
      'What it printed comes back scrubbed, and the read is kept on your issue as ops.read.',
      'A run that is not live in this project, or a read it does not declare, is refused by name.',
    ],
    example: { run: '3f2b9c1e-7a4d-4e8b-9c2f-1a6d5e4b3c2a', args: { code: 'RIV-68493' } },
    redFlag:
      'Reading production through a credential on your box instead of a read the project declares.',
    family: 'issue-work',
    audience: ['run'],
    scenarios: ['a run reading production through its box’s credential: ISS-707'],
  },
} satisfies Record<string, CapabilityCardBody>;

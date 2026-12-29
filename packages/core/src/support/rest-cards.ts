// The capability cards of the support doors a project's master or run calls over REST (ISS-1251),
// beside their routes (`routes.ts`, `session-routes.ts`, `channel-routes.ts`, `run-reads.ts`),
// keyed by the door as the published contract lists it and built into the door catalog by
// `mcp/rest-cards.ts`. A room session's own acts are forge_support's (`act-cards.ts`), so their REST
// twins carry no card here. Written from the calls these doors took on forge, 2026-10-17 to 11-16.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { TREE_ASK_OTHER_MATTER } from '@forge/contracts/conversation-tree';
import { webBaseUrl } from '../lib/web-base-url.js';
import { recordLinkOn } from '../messaging/internal-codes.js';
import { MASTER_FIX_REST_CARDS } from './master-fix-cards.js';
import { MASTER_LEDGER_REST_CARDS } from './master-ledger-cards.js';
import { OWNER_ASK_REST_CARDS } from './owner-ask-cards.js';
import { ROOM_INCIDENT_REST_CARDS } from './room-incident-cards.js';

export const SUPPORT_REST_CARDS = {
  'POST /api/projects/:id/support/master-posts': {
    purpose:
      'Posts a named report (a release line, a check, the daily review) in a room only the team reads, as the room’s bot, in the master’s own words.',
    situations: [
      {
        when: 'you name no thread',
        do: 'it lands in your project’s own thread of an operations room, or the report thread of any other room the team reads; a users’ room refuses it. The answer’s `thread` and `landedIn` say where it went',
        watch:
          'no master post goes at a room’s top level, where reports bury the room’s own talk (ISS-1224); a post that landed in the wrong thread is taken back with `DELETE /api/projects/:id/support/master-posts/:messageId` within its edit window, then posted where it belongs',
      },
      {
        when: 'a release line, a release check or other report goes in a team room’s thread',
        do: 'name it with `report`: "release <version>" of a release of this project, or "daily review <date>" of a day it fired; it updates only your own earlier post of that report',
        watch:
          'a `report` no record backs is refused SUPPORT_MASTER_POST_NOT_A_REPORT, and any post in a thread a member wrote in, your project’s own thread of an operations room included, SUPPORT_MASTER_POST_MEMBER_THREAD, naming master-tells: master-posts is a team-only report that holds only until a member writes in, and master-tells is how anything a member reads is told',
      },
      {
        when: 'a post in a thread of a room you voice promises something (“I will ask you X”, “I will send Y”)',
        do: 'name it in `promise` (`what`, `dueInHours`, default 24, and `waitsOn` where it waits on an issue: `issue <key> live`, else warned SUPPORT_PROMISE_WAITS_ON_NOTHING); core stores it before the words go out and the answer’s `promise` is its id. When you do it, post the result naming that id in `closes`',
        watch:
          'only a post the chat server delivered closes it, so a prepared question never sent leaves it open and it comes back in your pass once due; a promise or `closes` in any room you do not voice is refused SUPPORT_PROMISE_NOT_VOICED, an id that is no promise of that thread SUPPORT_PROMISE_UNKNOWN, one already kept SUPPORT_PROMISE_CLOSED',
      },
      {
        when: 'your post takes an ask a person made of your project (you will do something for them)',
        do: 'mark it `"tookAsk": true` and give it a `promise` with its due; outside a room you voice, record it with `POST /api/projects/:id/support/owner-asks`',
        watch:
          'a take with neither a promise nor a record within ten minutes, and a promise past its due with no post closing it, are listed in the owner’s evening message (REQ-130 BC-4)',
      },
      {
        when: 'a post in a thread of a room you voice puts a question to a person',
        do: `name it in \`ask\` (\`person\`, \`subject\`, \`statement\`, the tree ask door’s fields): core reserves its slot before the words go out and marks it sent once they have; the answer’s \`ask\` is its id. For an open Forge question, name its id in \`asks\` too: your brief then lists it asked, not to put again. ${TREE_ASK_OTHER_MATTER}`,
        watch:
          'a person who holds an outstanding ask on the subject, in this room or any other, refuses the post TREE_ASK_OUTSTANDING naming the earlier ask and its time, and nothing is posted: wait for it. An `ask` outside a thread of a room you voice is refused SUPPORT_ASK_NOT_VOICED, an `asks` naming another project’s question SUPPORT_ASKS_OTHER_PROJECT',
      },
      {
        when: 'a post asks a person something (an approval, a choice), or you are about to ask them again',
        do: 'name it in `matter`, a few words, as the example does: the thread, or the room for a post opening one, is told it once, and the draft check lists what it was told. A new version of it edits that post: `PATCH /api/projects/:id/support/master-posts/:messageId`',
        watch:
          'a second post naming a told matter is refused SUPPORT_POST_MATTER_TOLD naming the earlier post; a post naming no `matter` is never checked, so a re-ask without it posts again (an approval was asked six times)',
      },
    ],
    practice: [
      'Read the thread first (`GET …/master-posts/threads/:thread`): post nothing the room agent or another master already said. `claimedBy` on a message names the project that took it; one answer per message is your own discipline, so leave it to that project unless it hands it over.',
      'A report goes in the room’s report thread: name the room’s `reportThread` from the rooms read as `thread`, never an asker’s thread.',
      'Show a person only what opens in the chat: a marked screenshot or a rendered diagram as a picture, never a path, a file:// or a localhost link on this box. In a voiced room `attachments` posts it: an upload, or `{ target: "checkout", path }`, a picture `forge-runner api` reads from your checkout.',
    ],
    example: {
      rid: 'GENERAL',
      text: 'Do you approve the new proxy for the import site?\n1) Yes - I switch it today\n2) No - I keep the old one\nI recommend 1: the old one drops one call in ten.',
      matter: 'import proxy approval',
    },
    // FB-832 (adminhub-api's master, 2026-11-23): a post naming no thread landed beside an ask, the
    // card saying neither where it would go nor how to take it back (ISS-1433)
    // forge, 2026-10-17..11-16: 13 of 29 posts refused, among them top-level posts in a users' room
    // (SUPPORT_POST_NEEDS_THREAD) and a second telling of one result (SUPPORT_MASTER_POST_ALREADY_TOLD)
    redFlag:
      'Posting words in a room beside its agent, or at a users’ room’s top level, or telling a thread a result it was already told, or asking a person again in a new post naming no `matter` instead of editing the first.',
    family: 'rooms',
    audience: ['master'],
    scenarios: [
      'the ePOD release posts told in the asker’s thread once checked live',
      'a post naming no thread landed in the project’s thread beside a room agent’s ask (FB-832)',
    ],
  },
  'POST /api/projects/:id/support/master-carries': {
    purpose:
      'Stores every file and picture of a member’s room message on the feedback or issue filed from it, and a feedback’s on its issues.',
    situations: [
      {
        when: 'you file or update a feedback or an issue from a member’s message that carries files or pictures',
        do: 'name the room, the member’s message and the item (`attachTo`: FB-n or ISS-n) once it exists; the answer lists each file as carried, already there or not carried, with why',
        watch:
          'say the person need not resend only of what the answer lists `complete: true`; a file listed in `notCarried` is not on the record, so ask for that one again',
      },
      {
        when: 'a file of the message is listed in `notCarried`',
        do: 'tell the person that file did not arrive and ask for it again; the rest is on the record',
      },
    ],
    practice: [
      'Read the files first through the context door (`GET …/support/context`): it shows what is already on the item, so you carry only what is missing; carrying twice adds nothing.',
      'The files are the record’s from then on: the builder of the issue reads them there, never from your session.',
    ],
    example: { rid: 'GENERAL', message: 'q7XkP2mN9aB4cD8e', attachTo: 'FB-62' },
    // roto, 2026-12-18, SidCRM: FB-62 and ISS-125 carried none of the three files its member sent
    redFlag:
      'Telling a member they need not resend a file that no record of Forge holds, or filing from a message and leaving its files in the chat.',
    family: 'rooms',
    audience: ['master'],
    scenarios: [
      'a master told a member they need not resend files it had not carried (SidCRM, FB-62)',
    ],
  },
  'POST /api/projects/:id/support/master-members': {
    purpose:
      'Records a member’s roles and what to ask them on a group of your project, so the next turn, in this room or another, reads it and does not ask again.',
    situations: [
      {
        when: 'a person tells you, or a message shows, what a member is for (“Thuan owns Customer Request”)',
        do: 'record it once: `rid` of the group, `member` their chat username, `roles` (user, product, technical, maintenance or bot), and `askFor` in a few words where there is something to ask them for',
        watch:
          'the record is shared by every turn and every room of the project: read it first at the context door (`records`), and write a role only of someone you checked; it is written as confirmed by you and replaces what was inferred',
      },
    ],
    practice: ['Name the member by chat username, never by display name or id.'],
    example: { rid: 'GENERAL', member: 'thuan', roles: ['product'], askFor: 'Customer Request' },
    // BC-10, judge round 2: a master had no door to write a role or note, and support.member refused it
    redFlag: 'Asking a member again who holds a role you were told or recorded earlier.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a role a member was told to hold, asked of them again: BC-10'],
  },
  'POST /api/projects/:id/support/master-release-decisions': {
    purpose:
      'Records a declared decider’s go or hold on a release said in a room you voice, citing their own message; the release moves as a session’s record moves it.',
    situations: [
      {
        when: 'a decider the project declares says go, approved or hold on a release in a room you voice, and no room session is there to record it',
        do: 'record it at once: `rid` of the room, `thread` and `message` of their own message, `project`, the whole `version` and `decision` (`approve` or `return`); your reply then reports what the answer says moved',
        watch:
          'a message not a member’s own in that room is refused SUPPORT_RELEASE_DECISION_NOT_HIS_MESSAGE, an undeclared speaker SUPPORT_DECIDER_NOT_DECLARED, a room you do not voice SUPPORT_RELEASE_DECISION_ROOM_NOT_VOICED; nothing is recorded then',
      },
    ],
    practice: ['The record names you as recorder and quotes their message as its source.'],
    example: {
      rid: 'GENERAL',
      thread: 'a1b2c3',
      message: 'd4e5f6',
      project: 'forge',
      version: '0.80.0',
      decision: 'approve',
    },
    redFlag:
      'Asking the orchestrator to approve a release on a decider’s go said in a room you voice.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a decider’s go said in a room its master voices, recorded by no door: ISS-2199'],
  },
  'POST /api/projects/:id/support/master-rulings': {
    purpose:
      'Records a ruling said in a room you voice as the speaker’s own on the issue, citing their message; a production ruling lets the issue’s run read protected keys.',
    situations: [
      {
        when: 'in a room you voice, a project admin says a run may do a production act (use a protected key on production), or the owner says an act on another environment may be done, and no room session is there to record it',
        do: 'record it at once: `rid` of the room, `thread` and `message` of their own message, `project`, `act` (`issue.rule_production` for a production-tier environment, `issue.rule` for any other), `item` the open issue and `ruling` { act in their words, environment }; your reply then says what the answer recorded',
        watch:
          'the room act’s checks hold: a message not theirs SUPPORT_FORGE_ACT_NOT_HIS_MESSAGE, a writer not the grant’s owner SUPPORT_FORGE_ACT_NOT_THE_OWNER, no project.admin (project.write for issue.rule) PERMISSION_FORBIDDEN, a room you do not voice SUPPORT_RULING_ROOM_NOT_VOICED, production sent as issue.rule SUPPORT_RULING_ENVIRONMENT_IS_PRODUCTION; nothing is recorded',
      },
    ],
    practice: [
      'The ruling is theirs, written as a person’s; its why and the room’s record name you as recorder. Never ask them again or send them to the issue page.',
    ],
    example: {
      rid: 'GENERAL',
      thread: 'a1b2c3',
      message: 'd4e5f6',
      project: 'forge',
      act: 'issue.rule_production',
      item: 'ISS-75',
      ruling: { act: 'Use the mail relay password for the node rollout', environment: 'production' },
    },
    redFlag:
      'Calling support.owner_forge_act from your own session, or asking an admin again for a ruling they already typed in a room you voice.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['an admin’s typed ruling in a room its master voices, recorded by no door: ISS-2354'],
  },
  'POST /api/projects/:id/support/master-notes': {
    purpose:
      'Keeps a standing note on a group of your project (a fact or an instruction of that room), read back at the context door by every later turn.',
    situations: [
      {
        when: 'something about a room will matter in a later turn (who decides there, what they do not want asked, a name they use)',
        do: 'write it as one short note: `rid` of the group and `text`; the answer’s `mark` is how a later call corrects it',
        watch:
          'a note that changed is replaced, not added beside the old one: send the old note’s mark as `replaces` (read it at the context door, `records.notes`); nothing private goes in it',
      },
    ],
    practice: ['One idea per note; the record is read whole by every turn.'],
    example: {
      rid: 'GENERAL',
      text: 'Orders are confirmed by Thuan before 5pm; do not ask the shop.',
    },
    redFlag: 'Keeping what a room told you in a private memory the next session never reads.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['what a room told a master kept in a memory no later turn read: BC-10'],
  },
  'POST /api/projects/:id/support/master-draft-checks': {
    purpose:
      'Reads a draft post against the room-reply shape before you send it: lines, an option block with no recommendation, background above a question, a table as text.',
    situations: [
      {
        when: 'you have drafted a post to a room (an answer, a result, a question to a person) and are about to send it with master-posts',
        do: 'send the draft as written: `draft` (and `rid` of the group where you hold several, `attached` naming its pictures); shorten what it flags, put a question in one block, or hold, then post',
        watch:
          'it refuses nothing and keeps nothing; a post naming `asks` that is not the one question block comes back with a note naming each rule, and stands',
      },
      {
        when: 'your draft asks a person something, and you know the thread it posts into',
        do: 'send `thread` with it: where the person already wrote there after your first post, `answered` lists their messages with the chat message id, and `decided` lists what the project already recorded on the same subject with the issue it stands on; read them, apply the answer instead of asking again, and record it with `POST /api/projects/:id/support/room-decisions`',
        watch:
          'both are findings you weigh, never a refusal: the post is yours to send or hold. A statement raises neither, and a post naming `asks` that asks nothing records no ask',
      },
      {
        when: 'your draft says what an item holds, advises a new issue, gives a count, tells an update again, or promises a result in a thread',
        do: 'ground it first: what an item holds comes from its notes and sub-items read this turn, else say you did not read them; search the open issues and name the one that holds it before you advise a new one; a count you did not take exactly is worded as inferred',
        watch:
          'one update is posted once, never a second post of it; promise a result only in a thread that takes your post, and where this one would refuse it, say where it will land (FB-1223, FB-1068)',
      },
    ],
    practice: [
      'The outcome is the first line, at most 5 lines; longer goes in a picture or a page you link.',
      'A question: the question, an option per line with its cost in a few words, one line recommending and why, a last line with how to answer (`Reply 1 or 2`, several `Reply 1a 2a`).',
    ],
    example: { draft: 'Done: the fix is live.\nNothing else is open.' },
    redFlag:
      'Posting a question or a long report to a room without having read the draft against the room-reply shape.',
    family: 'rooms',
    audience: ['master'],
    scenarios: [
      'a master posts a seven-line report and a question with no block to a room unchecked: ISS-2045',
      'a reply says an item’s notes give no reason, from a lookup that read only its title: FB-1223',
      'a reply advises a new issue where an open one already holds the matter: FB-1223 (ISS-484)',
      'an approximate count told as exact: FB-1223',
      'one production update posted twice in one thread: FB-1068',
      'a result promised in a thread that then refused it: FB-1068',
    ],
  },
  'POST /api/projects/:id/support/room-decisions': {
    purpose:
      'Records what a member decided in a room, with a stable key, on the feedback or issue it is about; the plan, build and judge of its issues read it.',
    situations: [
      {
        when: 'a member answers a choice (“1b”, “default not required”) in a room thread',
        do: 'record it once: `attachTo` the FB-n or ISS-n, a stable `key` (lower case, such as `default-required`), the `value` as the member chose it, `by` their name, and `message` as `rid/messageId`; where it settles a question a person owes, `question` as that question’s id, which is what lets an answer cite it (`by` must be the owner’s name)',
        watch:
          'the same value again answers 200 `already`; another value for a held key is refused SUPPORT_DECISION_KEY_HELD naming the held value, so a member is never asked what they already answered',
      },
      {
        when: 'the member reconsidered a held key',
        do: 'send the new value with `supersedes` (the held row’s id) and `changed` (what is different now)',
        watch: 'the old value stands until a row supersedes it; nothing is edited or deleted',
      },
      {
        when: 'a person answered you in a room, and before you put any question to a person',
        do: 'record the answer on the issue it settles at once, so a fresh pass reads it in Forge records and not from thread memory; before you ask, search the whole project by subject with `GET /api/projects/:id/support/room-decisions?about=<the question in words>`, which lists the matching current decisions with the issue each stands on, and cite that issue instead of asking from a sibling',
        watch:
          'a person answered once is answered: four asks after one answer (epod, 2026-12-23) and the same ruling asked again from a sibling issue (gwork, ISS-237) are what this stops',
      },
      {
        when: 'you plan, build or judge an issue',
        do: '`GET /api/projects/:id/support/room-decisions?attachTo=ISS-n` lists the decisions on the issue and on the feedback it came from; a spec that disagrees with a current value yields to it, and you say so',
        watch:
          'asking the member a key already answered, with a recommendation against it, is the failure this exists to stop',
      },
    ],
    practice: [
      'Group related decisions of one post under stable numbers, and record each answer under its own key.',
    ],
    example: {
      attachTo: 'FB-62',
      key: 'default-required',
      value: 'not required',
      by: 'tungdd',
      message: 'GENERAL/q7XkP2mN9aB4cD8e',
    },
    // roto, 2026-12-18, SidCRM: tungdd chose 1b and ISS-124's judge planned to put the default back to him
    redFlag: 'Asking a member again for a choice they made in the room, against their answer.',
    family: 'rooms',
    audience: ['master', 'run'],
    scenarios: [
      'a member was asked again for a choice they had made in the room (SidCRM, ISS-124)',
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
      {
        when: 'a room should hear a need of the owner’s',
        do: 'hand its facts here, never to `master-posts`: the technical thread’s agent is the one voice and puts it to the owner in one post',
        watch: 'words naming no `report` are refused SUPPORT_MASTER_POST_NOT_A_REPORT in any room',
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
  'POST /api/projects/:id/support/master-tells': {
    purpose:
      'Hands a room’s bot plain facts for a thread; the bot tells the room in its own words and language.',
    situations: [
      {
        when: 'a result, a check or a release should reach people in a room its product’s users read',
        do: 'name the asker’s thread and write the facts for the bot: what changed, where it runs, what to check again',
        get watch() {
          const link = recordLinkOn(webBaseUrl());
          return `never write the sentence the room should read; the bot restates it with no keys or shas; a box path, file:// or localhost link is refused SUPPORT_INTERNAL_CODE: ${link ? `link the record as ${link}` : 'this deployment has no web address set, so name the record by its title'}`;
        },
      },
      {
        when: 'a room should hear an answer, or a release you watched go live is to be told in the project’s thread',
        do: 'hand its page’s `card` to the room’s bot: the lines as facts, `attachments: card.attachments`',
        watch:
          'the cover and shots are the judges’ marks; pick no file of your own; in a room you voice master-tells is closed (SUPPORT_RELAY_CLOSED): post the shots with master-posts `attachments`',
      },
      {
        when: 'a person should get a file, images or a PDF that a Forge upload already holds, in their thread',
        do: 'name each upload in `attachments` (`{ target: issue | comment | session, attachmentId }`, at most four) beside the facts: the room’s agent posts them in the thread and says what they show; in a room you voice there is no agent, so put them in master-posts instead',
        watch:
          'master-posts takes the same `attachments` in a room you voice, posted after your text; in any other room it is refused SUPPORT_MASTER_POST_FILE; attach the file to the issue first',
      },
      {
        when: 'the thread is refused SUPPORT_THREAD_UNKNOWN: the chat server holds no such thread in that room',
        do: 'hand nothing and post nothing: check the thread id and rid; a thread no member wrote in takes the facts and the agent opens its turn there',
        watch:
          'there is no route that puts your words in a users’ room instead; a file goes in `attachments` here, and the agent posts it',
      },
      {
        when: 'the answer is not `told: true`',
        do: 'nothing has been posted: read its `state` (queued, woken, stayed_silent, edited or failed) and `reason`, and GET the `outcome` route with its `tellId` until the state is posted or ends; where the bot stayed silent or its post was refused, hand it the facts again with what was missing, or act on `refusal`',
        watch:
          '`told` is true only once the bot posted: a recorded tell is not a told one, and a turn that ended with no post is on the room’s record as tell_unposted',
      },
    ],
    practice: [
      'Read the thread first (`GET …/master-posts/threads/:thread`): hand over only what the bot did not already tell. State what a supplier covers only after reading every brand, supplier and the stg data this turn; correct a wrong fact here once the case is resolved, else say again in the case.',
      'master-posts stays only for a named report (a release check, the daily review) in a room the team reads; a need of the owner’s goes the same way, by `POST …/technical-needs`.',
      'An attachment is handed to the room agent, not posted in the thread: you upload it first (to its issue, comment or session) and name its id in `attachments`; the agent decides whether and how to show it.',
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
      'a hand-over the bot read and posted nothing for reads stayed_silent, never told: ISS-1585',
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
  ...MASTER_FIX_REST_CARDS,
  ...MASTER_LEDGER_REST_CARDS,
  ...OWNER_ASK_REST_CARDS,
  ...ROOM_INCIDENT_REST_CARDS,
} satisfies Record<string, CapabilityCardBody>;

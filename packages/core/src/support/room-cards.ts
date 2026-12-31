// The capability cards of the acts a room agent works a thread by (ISS-1251): deciding a message,
// knowing who it answers, answering or staying silent, handing on what it cannot do, and auditing
// what it posted. Each card sits beside the door (`tool.ts` declares them on forge_support), and the
// room brief's map renders its lines from them (`room-conduct.ts`), so one text teaches each act.
// Written from real use: the room actions of 01/11-15/11 (6,935 across 13 rooms, ISS-1243's
// analysis), the AdminHub-Support transcript, and the Forge-Communicate turns ISS-1250 replayed.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';
import { REPLY_CARD } from './reply-card.js';

const THREAD = '86aGqsokzYezYNdvF';
const MESSAGE = 'pX4cQe9TnB2wLs7Rk';

export const ROOM_ACT_CARDS = {
  decide: {
    purpose:
      'Records what you decided for each message you were handed: answer, gather, ask or stay silent, and which project it concerns.',
    situations: [
      {
        when: 'a message comes in',
        do: "decide from its meaning which project it concerns (its head's `routing` before any guess) and what it needs, and record that with support.decide, one per message, a silence included",
      },
      {
        when: 'a message is vague',
        do: 'gather on your own first (decision gather: the thread, the sender’s history, support.search and support.issues of the projects you follow); ask the person what you still need (decision ask), each question with the answer you recommend, only once that is exhausted',
      },
    ],
    practice: [
      'Name the signals you used; a project the words alone suggest, against the thread’s and the sender’s history, is a low-confidence guess.',
      'decision silent is the message’s stated silence: no support.silent after it.',
      'A head `routing.threadProject` is that project’s own recorded thread: the message concerns it whatever name the person uses (an owner may say hphome for gwork), and is answered or carried on with support.case_say, never silent as out of scope.',
    ],
    example: {
      thread: THREAD,
      message: MESSAGE,
      decision: 'answer',
      project: 'epod',
      signals: ['thread_history', 'sender'],
      confidence: 'high',
      why: 'the thread is about the ePOD release just posted',
    },
    // ISS-1243: sid-desk filed mail-server work (FB-2, FB-3) that sidcorp-mail owned, chosen from
    // the message text alone; all 35 cross-project records carried no key
    redFlag:
      'Picking the project from the message’s words alone, against its thread and sender: sid-desk filed mail-server work that sidcorp-mail owned.',
    family: 'room.message',
    audience: ['bot'],
    scenarios: ['mail-server work filed under sid-desk from the words alone'],
  },
  asker: {
    purpose:
      'Reads who wrote a message and the thread around it: their Forge account and roles, how to address them, and the lines before it.',
    situations: [
      {
        when: 'a message comes to you',
        do: "read who wrote it and the thread around it with support.asker { thread, message } before you act on it (a short ruling speaks of what was just said there), and answer them, nobody else, at their `reader`'s depth: to the owner, the decision or result first and no internals; to a team member, the detail; to a user, plain words",
      },
    ],
    practice: [
      'Keep the roles it suggests with support.member where the record holds none.',
      'Answer with the deliverable asked for (a curl, an API, a number, a file), short; a process as numbered steps, all in one post.',
    ],
    example: { thread: THREAD, message: MESSAGE },
    // ISS-1250, 16/11 02:21: the owner's "language per the setting, English by default" answered the
    // ePOD master's 02:18 post on the product's errors; the bot read it alone, as about its settings.
    // ISS-1243: a reply to thuanhtm's question was addressed to @anhhtt.
    redFlag:
      'Reading a ruling alone: on 16/11 the owner’s “language per the setting” answered the post just above it on ePOD’s errors, and the bot took it for its own settings.',
    family: 'room.message',
    audience: ['bot'],
    scenarios: ['a ruling read alone: “language per the setting” after the 02:18 post'],
  },
  member: {
    purpose:
      'Keeps a member’s roles in the channel record (user, product, technical, maintenance, bot) and what to ask them for.',
    situations: [
      {
        when: 'a writer’s `roles` read unknown, or support.asker suggests roles the record lacks',
        do: 'keep them with support.member { member, roles, message }, naming the member by username (`from.name`), never their id',
      },
    ],
    practice: [
      'A member a person confirmed is refused and stays as it is.',
      'Nothing secret or personal (an email, a phone number) goes into the record.',
      'A form of address a person gave or confirmed (`anh Thanh`) is kept with `address`, even on a member a person confirmed.',
    ],
    example: {
      member: 'thuanhtm',
      roles: ['user'],
      askFor: 'a screenshot of the order page',
      message: MESSAGE,
    },
    // ISS-1250: Forge-Communicate's record held 0 members on 16/11 (AdminHub-Support 5), so its bot
    // answered the organization's owner knowing nothing of him
    redFlag:
      'Leaving the record empty: Forge-Communicate held no member on 16/11, so its bot answered the organization’s owner as a stranger.',
    family: 'room.record',
    audience: ['bot'],
    scenarios: ['a member record left empty: the owner answered as a stranger'],
  },
  rule: {
    purpose:
      'Keeps an instruction a confirmed team member or the owner gave for this channel as a rule linked to their message.',
    situations: [
      {
        when: 'the room’s decider or a confirmed team member decides something, or something stays open and a person owes it',
        do: 'keep it with support.rule { thread, message, text, entry: decision | wait, recheck, replaces? }, so no later turn or session asks it again; where it is answered, send the new entry with replaces',
      },
      {
        when: 'a confirmed team member or the owner says how this channel is to be answered',
        do: "keep it with support.rule { thread, message, text }, the instruction understood and written as the logic it means (entities, rules, states, who acts), never a quote, asking them to confirm where the mapping is unsure, the source who and when; a ruling naming who decides an act also goes with support.record to the project, since the project's rulings hold that",
      },
    ],
    practice: [
      'A rule replaces the one it corrects rather than standing beside it, and is no stricter than they asked.',
      'The same act keeps the room’s notebook: entry decision for what the decider decided and entry wait for what is open, each with recheck (when to read it again) and the message it came from; replaces names the mark of the entry it corrects or settles, and the notebook holds at most 40 live entries.',
    ],
    example: {
      thread: THREAD,
      message: MESSAGE,
      text: 'Answer in English unless the person writes in Vietnamese.',
    },
    // ISS-1250, 16/11 02:21: a ruling on ePOD's product errors was taken for one on the room, and the
    // bot answered that the room would not let it save a channel rule
    redFlag:
      'Taking a ruling on the product for a channel rule: on 16/11 the owner’s language ruling was about ePOD’s errors, not the room.',
    family: 'room.record',
    audience: ['bot'],
    scenarios: ['a ruling on the product taken for a channel rule'],
  },
  reply: REPLY_CARD,
  silent: {
    purpose:
      'Posts nothing for a message you were handed and keeps why, so a silence is a recorded decision.',
    situations: [
      {
        when: "a message is chatter or thanks, is for someone else (`to` others), or a Technical member already answered it; never one in a project's own thread (`routing.threadProject`) because the person names the project differently or you doubt the room's scope: that is answered, or carried on with support.case_say",
        do: 'support.silent { thread, message, reason }; never post to say you are not answering',
      },
      {
        when: 'a message comes back with `handedAgain` on its head',
        do: 'settle it now, by a reply or support.silent: an earlier turn left it unanswered',
      },
    ],
    practice: [
      'Every message you are handed ends in a reply or a silence; a turn that does neither is handed again.',
      'A message that calls you by name is never silent because its thread is another project’s: answer in one line whose it is, and hand it to that project in a case, support.case_say with its `project` (ISS-2043).',
    ],
    example: { thread: THREAD, message: MESSAGE, reason: 'thanks for the fix; nothing asked' },
    // ISS-1243: in the shared sid-email room, sid-desk posted a turn-failed line for a mail request
    // that was sidcorp-mail's
    redFlag:
      'Posting in a thread another binding holds: in sid-email, sid-desk posted a failure line on sidcorp-mail’s request.',
    family: 'room.answer',
    audience: ['bot'],
    scenarios: ['a failure line posted on a mail request another binding holds'],
  },
  thread: {
    purpose: 'Reads a thread so far, oldest first, each message with the id you cite it by.',
    situations: [
      {
        when: 'you need what was said earlier in a thread, or the id of a message to cite with support.agree',
        do: 'read it with support.thread { thread }',
      },
      {
        when: 'you answer on mentions and a thread holds replies you were not handed',
        do: 'read the rest with support.thread before you answer',
      },
      {
        when: 'a search hit names another group of your project (`room:`), or the thread is longer than the 60 lines you get',
        do: 'support.thread { thread, room, lines } reads it, `lines` up to 200',
      },
    ],
    practice: [
      'Cite an earlier message by its id rather than asking the person to say it again.',
      'It reads for the room’s own session only: a project’s master reads a thread, one where nothing is owed included, with `GET /api/projects/:id/support/master-posts/threads/:thread?rid=<room>`, and its bound room’s recent top-level messages and threads with the room’s rid as `:thread`.',
      'Whether a message was answered, is still owed and to whom, or owes nothing, apart from whether Forge filed it, a master reads in `GET /api/projects/:id/support/rooms/:roomId/actions`: each message’s `answer` and `filing`.',
    ],
    example: { thread: THREAD },
    redFlag: 'Asking a person to say again what the thread already holds.',
    family: 'room.message',
    audience: ['bot'],
    scenarios: ['asking which of two the person meant when the thread said it'],
  },
  search: {
    purpose:
      'Searches your project’s records, or a followed one’s, through the find door, and looks up its published API contracts; each hit carries its citation.',
    situations: [
      {
        when: 'someone asks how the product works or what an API takes',
        do: "support.search { query, project } and answer from the hits in your own words, keeping each hit's `cite` in the post's `why`; a room read by the project's own people gets it in brackets",
      },
      {
        when: 'what a person says may already sit in another group or a case of your project',
        do: "support.search { query, in: 'rooms' } finds the line, support.search { query, in: 'cases' } the case (support.case_read { case } reads it), before you ask them again. These reach your own project's groups and cases only; another project's is refused by name, and no credential comes back",
      },
    ],
    practice: [
      'The records are its terms, rules, knowledge, lessons and reference sources, in the find door’s ranks, a term found by any of its aliases; the API operations are a lookup of its current contracts, cited `openapi:`.',
      'What the product can do is what its knowledge and project document say; where neither says it, that is a reason to hand it on in a case (support.case_say) for a deeper read, never an answer.',
    ],
    example: { query: 'order export size column', project: 'adminhub-api' },
    redFlag:
      'Saying the product does something no hit and no project document says, or answering without the hit’s cite.',
    family: 'room.facts',
    audience: ['bot'],
    scenarios: ['what the product does told with no hit cited'],
  },
  image: {
    purpose:
      'Reads a picture a member’s message carries, fetched by Forge from the chat server your box cannot reach.',
    situations: [
      {
        when: 'a message carries pictures (`images` on its head)',
        do: 'read each with support.image { message, n } before you answer; say so of one you cannot read',
      },
      {
        when: 'you answer in a thread, whatever the message in front of you carries',
        do: 'list every picture the thread holds with support.image { thread } and read each before you answer: a person’s screenshot is evidence and comes before code',
      },
    ],
    practice: [
      'A record carries only the pictures you name; leave out one showing a secret.',
      'It serves the room’s own session: a project’s master opens a member’s picture with `GET /api/projects/:id/support/master-posts/threads/:thread/images?rid=<room>&message=<message id>&n=<n>`.',
    ],
    example: { message: MESSAGE, n: 1 },
    // ISS-1010: screenshots never reached the agent, which asked people to describe them; ISS-1243,
    // AdminHub-Support 14/11: one user, 40 posts of instruction, error screenshot, new instruction
    redFlag: 'Asking the person to describe a screenshot you can read.',
    family: 'room.message',
    audience: ['bot'],
    scenarios: ['one user, forty posts: instruction, error screenshot, new instruction'],
  },
  technical: {
    purpose:
      'Raises what you need (a permission, an approval, a finding, an ask of the owner) in the project’s one technical channel.',
    situations: [
      {
        when: 'you need a grant or an approval, or found what only a technical person can act on',
        // ISS-1416 (FB-824): a raise told landed in AdminHub API's thread had been refused there
        do: 'support.technical { thread, need, text } from the thread it arose in; tell that thread once, when the answer is in, never at the raise',
      },
    ],
    practice: [
      'The channel is the project’s own thread of the organization’s shared operations room, opened the first time it is needed; never the owner’s direct message with the bot. A project with no such thread is refused by name.',
      'The work thread hears nothing of a grant you lack; the channel hears your words alone, in its reader’s language, to him in the second person, never a “<project> asks:” lead. No intermediate message: a raise that needs his decision, or the one report when done.',
      'A raise held on his message in that thread: if he already ruled, make the act as him (support.owner_forge_act) and post no ask; if the thread promised it, say what came of it; then raise with answers.',
    ],
    example: {
      thread: THREAD,
      need: 'permission',
      text: 'adminhub-api: the room agent needs the catalog stock read to answer stock questions.',
    },
    // ISS-1243 item 12: 60 replies and 54 routed posts in 01/11-15/11 said "no permission" or "wait
    // for me", e.g. sid-email 06/11 "I am not yet allowed to share the mailbox"
    redFlag:
      'Telling a user thread you lack a permission or wait on someone: 114 posts did that across the rooms from 01/11 to 15/11.',
    family: 'room.hand-on',
    audience: ['bot'],
    scenarios: ['a missing grant told to the user thread: “I may not share the mailbox yet”'],
  },
  route: {
    purpose:
      'Sends a need where it belongs: a technical act to one Technical member, a business rule to one Product member.',
    situations: [
      {
        when: 'a need belongs to someone else',
        do: 'support.route it: a technical act to one Technical member, a business rule to one Product member, in the thread (a gap in Forge itself is a case for the project’s driver, support.case_say, never a route)',
      },
      {
        when: 'Forge itself failed you or refused what it should have done',
        do: 'support.case_say { title, body, thread, waitOn: { role: master } } with what failed (the driver files it with Forge; your credential holds no feedback door), react to the asker’s message with support.react and post ONE message when the answer is in; never post the refusal code',
      },
    ],
    practice: ['Mention the one member the channel lists for that route, by username.'],
    example: {
      thread: THREAD,
      to: 'technical',
      member: 'phatpt',
      text: 'the stock sync host needs its key rotated before Friday; the person asking cannot do it.',
    },
    redFlag:
      'Posting the refusal code in the thread, or mentioning a member the channel does not list for that route.',
    family: 'room.hand-on',
    audience: ['bot'],
    scenarios: ['a mention of a member the channel does not list: @phatpt'],
  },
  audit: {
    purpose:
      'Scores your own reply against the one rubric right after you post it; the verdict is kept and a failed line becomes a lesson.',
    situations: [
      {
        when: 'you posted a reply',
        do: 'audit it at once with support.audit { thread, message, failed, missed? }; let what fails shape your next reply',
      },
    ],
    practice: [
      'message is the messageId reply answered you; failed is [] where every line holds. Before short counts detail as surplus, read who asked: a technical asker (support.asker reader detail) who asked for the route, field or contract needs it, so it never fails short.',
      'Name in missed each capability the reply should have reached for, by its forge_find name; one_voice fails a reply that breaks the one voice or posts handed words as written; short fails a reply with more than the person needs, or one opening on what you read or which version, never for its length.',
      // ISS-1430: the code half failed a dated earlier read the agent's own reading let pass
      'Fails accurate: a live state with no read this turn, dated or not; an act only asked for told as running; or a claim no read or test reached (a change’s effect, an outside product, what you can do) told as fact; a screen claim from a handed row or code read; a check told as yours (“I checked”).',
    ],
    example: {
      thread: THREAD,
      message: MESSAGE,
      failed: [{ line: 'no_ui_directions', why: 'told the owner to press the approve button' }],
      missed: [
        { door: 'support.member', why: 'answered who may approve without reading the member card' },
      ],
    },
    // ISS-1250, release 0.4.0-dev.692 at 05:18Z: Forge-Communicate's reply verdicts read 7 replies,
    // 0 audited
    redFlag:
      'Posting and moving on, or auditing with missed left out where the reply skipped an act: the first seven Forge-Communicate replies carried no verdict.',
    family: 'room.answer',
    audience: ['bot'],
    scenarios: ['eight Forge-Communicate replies, none audited'],
  },
  guide: {
    purpose:
      'Hands you this room’s guide, the detail behind each line of your brief, by situation: the project’s or its organization’s where kept.',
    situations: [
      {
        when: 'a situation needs more than its line in your brief',
        do: 'read this room’s guide with support.guide {}, by situation; an act’s card is forge_describe { action: "support.<act>" }',
      },
    ],
    practice: [
      'A project or its organization may keep its own guide (knowledge entry room-agent-guide): follow it over what you recall.',
    ],
    example: {},
    redFlag:
      'Answering a situation from what you recall of the guide, where the project keeps its own.',
    family: 'room.facts',
    audience: ['bot'],
    scenarios: ['answering from the brief recalled instead of the room’s guide'],
  },
  ask_owner: {
    purpose:
      'Asks the owner what no record, log or code can answer, in the project’s technical channel; his reply returns to this thread.',
    situations: [
      {
        when: 'only the owner can answer a question',
        do: 'put the case to his seat first (support.case_say { case, body, waitOn: { role: owner }, options, recommendation }); he then answers it in his Forge list',
      },
      {
        when: 'a case waits on the owner and the decision is worth asking him in the technical channel as well as in his Forge list',
        do: 'support.ask_owner { thread, question, case } once for that wait, in plain words with no issue key or sha; when it answers an open Forge question, name it as forgeQuestion: the options and your recommendation in your own words; his reply there is written into the case, as is his answer in Forge',
        watch:
          'a second ask for the same wait is refused naming the first; the case is never copied into the channel, only your one question',
      },
    ],
    practice: [
      'Give the options and your recommendation, and say he can answer right there; a question for him is the only message to him before the work is done.',
      'His reply comes back marked answersYourQuestion; name the issue it is also written on as record.',
      'Where he agrees how a case is to be handled, keep it as his precedent with support.owner_forge_act { act: rule.write, item: precedent-<topic> }: scope, conditions, decision; never from your own say-so.',
    ],
    example: {
      thread: THREAD,
      question:
        'Add Varnish to the forge-ops deploy job now (recommended, ten minutes) or after the release?',
      record: 'ISS-201',
    },
    redFlag:
      'Asking the owner what a record, a log or the code answers, or asking him again from another thread.',
    family: 'room.owner',
    audience: ['bot'],
    scenarios: [
      'an owner question asked in plain words, with options and a recommendation',
      'the owner answers with a go-ahead: act on the recommendation and report, no second ask',
      'a go-ahead over a recommended step that deletes data still asks first',
    ],
  },
  answer_question: {
    purpose:
      'Answers a parked Forge question from the record, or records the owner’s chat answer to one he owes.',
    situations: [
      {
        when: 'a parked question is handed to you (its thread starts question-)',
        do: 'answer it from the record with support.answer_question { thread, source, option or answer } and post nothing; only if the owner is truly needed, a case waiting on him (support.case_say) and support.ask_owner for it',
      },
      {
        when: 'the owner answers an open question he owes, in any thread or in the technical channel',
        do: 'record his message with support.answer_question { thread, forgeQuestion, message, option } and file nothing for it; where his words pick none of the options, leave `option` out and send them verbatim as `answer`',
      },
    ],
    practice: ['Only his own message answers a question he owes.'],
    example: {
      thread: THREAD,
      forgeQuestion: '6f1c2a0e-5b7d-4c1e-9a3f-2d8e4b6c7a10',
      message: MESSAGE,
      option: 'a',
    },
    // ISS-916: the owner's answer written outside the asking thread reached no question, and was
    // filed as a new request
    redFlag:
      'Filing the owner’s answer as a new request instead of recording it on the question he owed.',
    family: 'room.owner',
    audience: ['bot'],
    scenarios: ['the owner’s answer refused: his chat account linked to no Forge account'],
  },
  approve: {
    purpose:
      'Attaches the owner’s approving message to the open item recorded from his thread, instead of filing a new one.',
    situations: [
      {
        when: 'the owner’s message in a thread approves an item recorded from it (a go on what it asked)',
        do: 'support.approve { thread, message, feedback } on that open item, and file nothing new',
      },
    ],
    practice: ['New work beside an open item is support.record with separate: true.'],
    example: { thread: THREAD, message: MESSAGE, feedback: 'FB-15', project: 'adminhub-api' },
    // ISS-1243: 16 of 79 bot records into adminhub-api, adminhub-fe and catalog-api were the owner's
    // approvals filed as new feedback; thread BeK4G held FB-15..19 of two projects
    redFlag:
      'Filing the owner’s approval as a new item: 16 of 79 records into the AdminHub projects were approvals of items already open.',
    family: 'room.consent',
    audience: ['bot'],
    scenarios: ['the owner’s approvals filed as new feedback: FB-15..19 in thread BeK4G'],
  },
  promise: {
    purpose:
      'Promises a person to tell them in their thread when an issue reaches an environment; Forge tells you when it does.',
    situations: [
      {
        when: 'a person waits on work recorded or carried in another thread or project',
        do: 'support.promise { thread, issue, environment } and react to the asker’s message with support.react; the act is the commitment, so post no line about it, and speak once in that thread when Forge tells you the environment serves it',
      },
    ],
    practice: [
      'Name the environment as the project calls it (staging, production); never promise a date.',
    ],
    example: { thread: THREAD, issue: 'ISS-167', environment: 'production', project: 'epod' },
    // ISS-1237: FB-640's agent posted a second result in thuanhtm's thread on work recorded from the
    // owner's thread, and was refused SUPPORT_ONE_RESULT_PER_REQUEST
    redFlag:
      'Posting a second result in a thread whose person waits on work recorded elsewhere: promise them instead.',
    family: 'room.live',
    audience: ['bot'],
    scenarios: ['a second result posted where the person waits on work recorded elsewhere'],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;

// The scenarios of the room acts a grant opens and of a room's reference acts (`support/ops-cards.ts`,
// `support/reference-cards.ts`), each read as a room agent reads it, under the room brief's map.
// Forge recorded one call of these in the 90 days to 2026-11-17 (GET
// /api/projects/forge/metrics/doors): Forge-Communicate's draft_feedback in thread 86aGq, refused
// OPS_ROLE_NOT_GRANTED. The rest are the situation the record that built the act names, with the good
// use its card teaches; a bad use is carried only where one was recorded.

import type { CardScenario } from '../lessons/index.js';

const NONE = 'forge door use, 2026-08-19..11-17: no call';
const REFS = 'ISS-1252 (reference sources a room learns from)';

export const ROOM_ACT_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'the owner’s two ePOD wishes drafted by a role not granted draft (FB-699)',
    card: 'support.draft_feedback',
    source:
      'Forge-Communicate, thread 86aGq, 2026-11-17 05:55:19: draft_feedback refused OPS_ROLE_NOT_GRANTED; routed to forge as FB-699 at 05:58:23',
    situation: 'The owner asks the operations room to file two wishes for ePOD',
    bad: 'Babo, whose role grants read and deliver, called draft_feedback and was refused',
    good: 'draft only where the role is granted draft, naming one target',
    teaches: [/and your role is granted draft/i, /Name one target/i],
  },
  {
    name: 'an issue moved for a member only once the act answers it moved',
    card: 'support.move',
    source: `the room acts a grant opens (support/ops-cards.ts); ${NONE}`,
    situation: 'A member asks the room to move an issue to review',
    good: 'move it naming their message and reason, and say so once the act answered',
    teaches: [/Never say it moved until the act answered that it did/i],
  },
  {
    name: 'a build from chat pushed on a branch of its own after a confirmer’s go',
    card: 'support.build',
    source: `the room's build grant (support/ability-acts.ts); ${NONE}`,
    situation: 'A change made in the room’s working copy is to reach the team',
    good: 'build on a branch of its own, then cite the confirmer’s go with support.agree',
    teaches: [/with a branch of its own/i, /cite the confirmer.s go with support\.agree/i],
  },
  {
    name: 'a deploy said live only once the deployment reads it',
    card: 'support.deploy',
    source: `the room's deploy grant (support/ability-acts.ts); ${NONE}`,
    situation: 'A person who may confirm asks for a deploy of a granted target',
    good: 'propose it, cite their go, then read support.deployment before saying it is live',
    teaches: [/say it is live only once support\.deployment reads it/i],
  },
  {
    name: 'a room’s reference sources read before researching a defect',
    card: 'support.references',
    source: `${REFS}; ${NONE}`,
    situation: 'A member asks why a sync fails, and the project has no settled answer',
    good: 'read its reference sources first, then the source itself, and cite it',
    teaches: [/read its reference sources first with support\.references/i],
  },
  {
    name: 'a source the owner named added for him, never sent to a screen',
    card: 'support.reference_add',
    source: `${REFS}; ${NONE}`,
    situation: 'The owner says to follow a repo for its worktree handling',
    good: 'add it citing his message, with why in his words and the areas',
    teaches: [/never send him to a screen to add it himself/i],
  },
  {
    name: 'a reference used in an answer cited with its take and why',
    card: 'support.reference_cite',
    source: `${REFS}; ${NONE}`,
    situation: 'A room answer used a source’s retry pattern and rejected its queue',
    good: 'cite the file read with take or reject and why, one per decision',
    teaches: [/a reject teaches as much as a take/i],
  },
  {
    name: 'a source used across several answers proposed with what it helped',
    card: 'support.reference_propose',
    source: `${REFS}; ${NONE}`,
    situation: 'A room agent used the same outside doc on three answers it is not listed for',
    good: 'propose it with the work it helped; never a page read once',
    teaches: [/A source earns its place by repeated use/i],
  },
  {
    name: 'the owner asks what the box’s per-project run limit is called (“chia slot”), and no term holds the word',
    card: 'support.term',
    source:
      'the owner, 2026-11-16: asked what "run slots" are called and nothing held the word; the room guide then sent a person’s word through support.record (ISS-1256 c9)',
    situation: 'A person calls a thing of the product by a word of their own',
    bad: 'the word was passed on through support.record, which files a defect, feature or request, and no term was written',
    good: 'find it first, then write it with support.term, citing their message, under its module',
    teaches: [/write with support\.term/i, /never pass a word on through support\.record/i],
  },
  {
    name: 'the room agent asks again for what an earlier case already settled',
    card: 'support.keep',
    source:
      'owner ruling 2026-11-28 (REQ-107 BC-5, ISS-1485): AdminHub’s room agent’s own reads fell from 8 a day to 0 or 1, the same cases asked of the master again',
    situation:
      'A case settled with the master, or the agent learned a recurring problem of the project or a fact of a user',
    bad: 'nothing was kept, so the next case like it was asked of the master afresh',
    good: 'keep one summary with its scope and when to check it again, and answer a later case from the note a turn hands in',
    teaches: [/support\.keep \{ thread, topic/i, /One topic is one summary/i],
  },
  {
    name: 'a flow’s change asked about in the room and answered without its log',
    card: 'support.workflow',
    source:
      'REQ-116 BC-1 and BC-3 (ISS-1545): a design’s edits were kept as no log a room agent could read, so what changed and why could only be answered from memory',
    situation: 'a person asks what changed in a flow, who changed it and why',
    bad: 'answered from memory of how the flow used to work, with no read of the design or its log',
    good: 'read support.workflow { flow } this turn and answer from its log: who, when, why, and what the entry changed',
    teaches: [/support\.workflow \{ flow \}/, /log you read this turn|never from an earlier turn/i],
  },
  {
    name: 'a flow’s logic changed in the room and left undrawn',
    card: 'support.workflow_edit',
    source:
      'REQ-116 BC-1 and BC-2 (ISS-1545): the room agent had no tool to edit a design, so a change to a flow’s logic waited for someone to redraw it and propose it',
    situation: 'the case decides a step of a flow changes, and the design is the project’s to edit',
    bad: 'told the room someone else will redraw the design and propose it, and wrote nothing',
    good: 'read the design, write the whole change with support.workflow_edit { thread, flow, baseRevision, document, why }, then say it is live and logged, with no approval to wait for',
    teaches: [/support\.workflow_edit \{ thread, flow, baseRevision/, /you call no propose/i],
  },
  {
    name: 'a user cannot find the menu item the agent said appears',
    card: 'support.look',
    source:
      'AdminHub-Support, PGPrints thread, 2026-11-19 05:53 and 06:37-06:38: a menu item said to show after enabling Using API; the user did not see it, and the next post said it shows only after a sync (ISS-1356)',
    situation: 'A user asks where a menu item is, after the master said the feature is live',
    bad: 'the room agent confirmed the item from what a master said, then corrected itself in the next post',
    good: 'look at the screen on the environment first, and say only what the look showed, or, where it cannot look, say so in one line naming what is missing',
    teaches: [/look first with support\.look/i, /never the thing anyway/i],
  },
  {
    name: 'a process of five steps told as a numbered list the person has to picture',
    card: 'support.render',
    source:
      'ISS-1522 note: the room agent was taught numbered steps for a process past 3 steps because no render tool existed; owner 2026-12-03: a screen, logic or workflow is shown as an image in the thread (ISS-1526)',
    situation: 'A user asks how an order moves from payment to shipment, a flow of five steps',
    bad: 'a text list of five steps and a line of explanation under each',
    good: 'render the flow with support.render { form: diagram } and post one short line with the picture in shots; only one fact stays text',
    teaches: [/support\.render/, /a flow of any length is drawn/i],
  },
  {
    name: 'three posts in eleven minutes for one matter: checking, unclear, cause',
    card: 'support.react',
    source:
      'AdminHub-Support, PGPrints thread Q8mjjHjyrk3u2zs89: a checking line, an unclear line, then the cause, with more to come (ISS-1475)',
    situation:
      'A user reports a sync that fails; the cause takes the agent several minutes to find',
    bad: 'a post saying it is checking, another saying the cause is unclear, a third giving the cause',
    good: 'react to the message with support.react, stay silent while it works, and post one message when it is done: cause, what was done, what they must do',
    teaches: [/support\.react/, /stay silent/i, /ONE message when it is done/i],
  },
  {
    name: 'a correction posted as a new message beside the post it corrects',
    card: 'support.edit',
    source:
      'owner 2026-12-03 (ISS-1535): the room agents posted a follow-up each time something changed, the correction beside the post it corrected, in rooms that read it as spam',
    situation:
      'The agent posted an answer, then read something that changes it, and no one has written since',
    bad: 'a second message starting with a correction, beside the first',
    good: 'edit the first post with support.edit { thread, message, text }, the whole post as it should now read',
    teaches: [/support\.edit \{ thread, message, text \}/, /edit/i],
  },
  {
    name: 'a master hands the room’s bot facts, never the words for a users’ room: FB-866',
    card: 'POST /api/projects/:id/support/master-tells',
    source:
      'FB-866 (SidPeak, 2026-11-25): a master’s own English report with shas, issue keys and tool words reached a users’ thread as the bot’s post (ISS-1468)',
    situation: 'A fix is live and the person who asked in a users’ room should hear it',
    bad: 'the master wrote the sentence for the room, shas and issue keys included, and it reached the users’ thread as written',
    good: 'name the asker’s thread and hand the bot the facts: what changed, where it runs, what to check again',
    teaches: [
      /name the asker.s thread and write the facts/i,
      /never write the sentence the room should read/i,
    ],
  },
  {
    name: 'a hand-over the bot read and posted nothing for reads stayed_silent, never told: ISS-1585',
    card: 'POST /api/projects/:id/support/master-tells',
    source:
      'orchestrator 2026-12-04 (ISS-1585): the sidcorp-mail master’s urgent disk warning got `told: true` while the mail room thread received no bot post',
    situation: 'A master handed a room’s bot facts and wants to know whether the person was told',
    bad: 'the master read `told: true` as the person told, though the bot’s turn ended with no post',
    good: 'read the hand-over’s state with its tellId: only `told: true` means the bot posted; a silent or refused turn is stayed_silent or failed and the facts go again',
    teaches: [/`told` is true only once the bot posted/i, /tellId/, /stayed_silent/],
  },
  {
    name: 'a master’s PDF for a room goes through its agent, never a post of its own (ISS-1568)',
    card: 'POST /api/projects/:id/support/master-tells',
    source:
      'owner 2026-12-04 (ISS-1568): he wanted the HP HOME options PDF, a gwork upload, delivered into his thread, and only the master’s own post could carry a file',
    situation: 'A document a Forge upload holds should reach a person in their thread',
    bad: 'the master posted the file itself with its own words beside the room agent',
    good: 'name each upload in `attachments` beside the facts, so the room’s agent posts the file in the thread and says what it shows',
    teaches: [/name each upload in `attachments`/i, /agent posts them in the thread/i],
  },
];

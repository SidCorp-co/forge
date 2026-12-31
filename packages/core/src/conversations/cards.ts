import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { TREE_ASK_OTHER_MATTER } from '@forge/contracts/conversation-tree';

const MESSAGE = '5b8e3d10-4c72-4f9a-b1e6-7a2d9c0f3e44';
const NODE = '9a4c6e20-1b3d-4d57-8e0f-2c6b8a1d3f55';
const PROJECT = '6f1c2a0e-5b7d-4c1e-9a3f-2d8e4b6c7a10';
const EVIDENCE = '7d1f3b50-2e4a-4c86-a0d9-4e6f8b0a2c77';
const PERSON = '4e2a6c80-3f5b-4d19-b7c3-6a8d0f2b4e88';

export const CONVERSATION_TREE_REST_CARDS = {
  'POST /api/conversations/:id/tree/place': {
    purpose:
      'Places an inbound message in the room’s tree as your own wording of what it means, with its transcript id.',
    situations: [
      {
        when: 'a message has arrived and you have read its main branch (`GET …/tree/branch?message=<id>`: path, open asks, effective decisions) and, where it pointed there, an earlier or a later branch',
        do: 'place it once: `open` a point, `attach` as a detail of one, `update` or `close` one; the point is yours to choose, nothing fixes it',
      },
      {
        when: 'the message needs no reply (an "ok", an approval)',
        do: 'place it anyway, as an `attach` or a `close` of the point it answers, so the next reader of the branch sees it was handled',
      },
      {
        when: 'a message holds an exact identifier, amount or name',
        do: 'put it in `fields` as given and keep the statement to what it means in the project’s context',
      },
    ],
    practice: [
      'Rewrite, never copy: a statement that holds the message is refused TREE_STATEMENT_COPIES_MESSAGE, and a field holding the whole message TREE_FIELD_IS_TEXT.',
      'A point with an effective decision takes no contradicting act: TREE_DECISION_HOLDS names it; only a new decision of the right person replaces it.',
      'A second open root for one issue or commit of the room is refused TREE_ROOT_SUBJECT_HELD naming the first: attach under it or update it.',
    ],
    example: {
      message: MESSAGE,
      acts: [
        {
          act: 'open',
          kind: 'question',
          statement: 'Whether the shop keeps the old checkout layout for the March campaign',
          project: PROJECT,
          fields: { site: '20436' },
        },
      ],
    },
    redFlag:
      'Answering a message without reading its branch first, or placing it with the message’s own words as the statement.',
    family: 'room.tree',
    audience: ['bot'],
    scenarios: [
      'a message answered without its branch read, and a question already open asked again',
    ],
  },
  'POST /api/conversations/:id/tree/asks': {
    purpose:
      'Holds a person’s slot on a subject before you send them a question, so the same question is never sent twice.',
    situations: [
      {
        when: 'you are about to ask a person something, and you have looked up the precedents (`GET …/tree/precedents?kind=…&subject=…&person=…`) and none covers the case and it is not a low-impact reversible one',
        do: `reserve the slot with \`person\`, \`subject\` and your own wording, and \`question\` where it puts an open Forge question of your project, send the question, then mark it sent with the transcript message that carried it. ${TREE_ASK_OTHER_MATTER}`,
      },
      {
        when: 'what you ask is an open Forge question of your project',
        do: 'name its id in `question`: it is held for anyone in any room, so a second ask of it is refused TREE_ASK_OUTSTANDING naming the first until that is settled withdrawn or expired, and the question reads as asked, of whom, where and when',
      },
      {
        when: 'the person answers or the question is dead',
        do: 'settle the ask (`…/asks/<ask>/settle`) as `answered`, `withdrawn` or `expired`, which frees the slot',
      },
    ],
    practice: [
      'A question remains only for money, credentials, an irreversible production act or direction; anything else is decided on a precedent or on your reading, with the assumption stated.',
      'Your project’s ask on the subject, or any of your project in this room when you name no `node`, refuses TREE_ASK_OUTSTANDING naming the earlier ask and its time: wait for it, or name the point in `node`. No node and none outstanding, or `opensPoint: true`, opens its own point.',
      'Reserve before you send: a crash between the two leaves a slot a person can read and settle, never a question sent twice.',
    ],
    example: {
      person: PERSON,
      subject: 'Checkout layout for the March campaign',
      statement: 'Asking Lan to confirm the layout for the March campaign before the build starts',
      project: PROJECT,
      node: NODE,
    },
    redFlag:
      'Sending a question to a person without a precedent lookup behind it, or again while one on the subject is outstanding.',
    family: 'room.tree',
    audience: ['bot'],
    scenarios: [
      'a person asked a second time while the first question was still open',
      'a reworded question to a person already waiting, sent with no point named',
      'a question sent where a precedent or a low-impact reading would have decided it',
    ],
  },
  'POST /api/conversations/:id/tree/asks/:askId/sent': {
    purpose: 'Marks a reserved ask as sent, with the transcript message that carried the question.',
    situations: [
      {
        when: 'you posted the question you reserved a slot for',
        do: 'mark it sent with `message` naming your own reply in the transcript, so the ask carries when and where it went',
      },
    ],
    practice: [
      'A slot never marked sent still holds the person’s place, so read the room’s asks before you reserve another.',
      'An ask already settled is refused TREE_ASK_SETTLED: reserve a new slot to ask again.',
    ],
    example: { message: MESSAGE },
    // forge: no call recorded; the one place the ledger learns a question went out
    redFlag: 'Posting the question and never marking the ask sent, so the slot reads as unsent.',
    family: 'room.tree',
    audience: ['bot'],
    scenarios: ['an ask posted and never marked sent'],
  },
  'POST /api/conversations/:id/tree/asks/:askId/settle': {
    purpose: 'Settles an ask as answered, withdrawn or expired, which frees the person’s slot.',
    situations: [
      {
        when: 'the person answered the question you asked',
        do: 'settle it `answered` with the answering message, and record what they decided as a decision',
      },
      {
        when: 'the question became moot, or its time passed with no answer',
        do: 'settle it `withdrawn` or `expired`, so the point it kept waiting opens again',
      },
    ],
    practice: [
      'An answered ask with no decision recorded leaves the next reader to ask again: record the decision in the same turn.',
      'A settled ask takes no further move: TREE_ASK_SETTLED.',
    ],
    example: { state: 'answered', message: MESSAGE },
    // forge: no call recorded; an ask left unsettled keeps a person’s slot held for good
    redFlag: 'Leaving an answered ask outstanding, so the slot refuses the next honest question.',
    family: 'room.tree',
    audience: ['bot'],
    scenarios: ['an answered ask left outstanding'],
  },
  'POST /api/conversations/:id/tree/decisions': {
    purpose:
      'Records what a person decided, on the messages they wrote, so it stands until a new decision of the right person replaces it.',
    situations: [
      {
        when: 'a person decided something (a layout approved, a scope chosen, a policy for a kind of case)',
        do: 'record it with `decidedBy`, `subject`, your wording, `evidence` (their messages) and a `kind` naming the kind of choice, in the same few words each time',
      },
      {
        when: 'a later message or your own reply seems to contradict a decision that stands',
        do: 'read it first (`GET …/tree/decisions`): it holds until the right person replaces it, so ask them or follow it',
      },
      {
        when: 'you settle a case yourself for a person, on a precedent that covers it or on an assumption you state',
        do: 'record it with `basis: "precedent"` or `basis: "assumption"` and say which in `conditions`, so the person replacing it later is counted as a reversal of yours',
      },
      {
        when: 'a person gives a new answer to a subject a decision already stands on',
        do: 'record it with `replaces` set to the standing decision’s id (read it first), as `basis: "stated"` with their message as evidence',
      },
    ],
    practice: [
      'A `kind` is what a later precedent lookup finds the decision by: word it as the kind of choice, never the case ("layout approval", not "March layout").',
      'Evidence is the decider’s own messages here; the newest dates the decision (none: TREE_DECISION_SOURCE_MISSING). Another’s replaces nothing (TREE_DECISION_NOT_YOURS); a standing subject is named in `replaces` (TREE_DECISION_REPLACES_MISSING, _MISMATCH).',
      'Your own precedent or assumption (`basis`) never replaces what a person stated (TREE_DECISION_HOLDS); say which it was in `conditions`, never record your choice as theirs.',
    ],
    example: {
      decidedBy: PERSON,
      subject: 'Checkout layout for the March campaign',
      kind: 'layout approval',
      statement: 'Keep the old checkout layout for the March campaign; revisit after it ends',
      evidence: [EVIDENCE],
      project: PROJECT,
    },
    redFlag:
      'Acting against a decision that stands because a later message sounded different, recording a decision with no kind, or recording your own assumption as if the person had stated it.',
    family: 'room.tree',
    audience: ['bot'],
    scenarios: [
      'a decision that stood flipped by a later message in another room',
      'a person reversed a decision the agent made and nothing counted it',
    ],
  },
  'POST /api/conversations/:id/tree/nodes/:node/archive': {
    purpose:
      'Marks a closed point for the archive, or takes the mark off; the point leaves the default read after one idle interval.',
    situations: [
      {
        when: 'a point is closed or dropped, and nothing on it will be asked or answered again',
        do: 'mark it `marked: true`; after a week idle it stays out of what you read for a message, and `?archived=include` fetches it when you judge you need it',
      },
      {
        when: 'a closed point turns out to matter again',
        do: 'unmark it, or read it with `?archived=include` for this turn only',
      },
    ],
    practice: [
      'An open point, and a point an ask still waits on, are refused TREE_ARCHIVE_NOT_CLOSED and TREE_ARCHIVE_ASK_WAITING: an ask waiting on a person is never archived.',
      'Archiving deletes nothing and touches no decision: a decision made on an archived point still stands and is still read.',
    ],
    example: { marked: true },
    // forge: no call recorded; the design keeps old context out of the prompt without losing it
    redFlag: 'Archiving a point to hide a decision or an ask that is still owed.',
    family: 'room.tree',
    audience: ['bot'],
    scenarios: ['a closed point archived while a decision on it still stood'],
  },
} satisfies Record<string, CapabilityCardBody>;

// The scenarios of the channel receiver's tree doors (ISS-2040, REQ-143; `conversations/cards.ts`).

import type { CardScenario } from '../lessons/index.js';

const SIDCRM =
  'REQ-143, born of the SidCRM repeat-ask (ISS-1985) and the flipped decision (ISS-1977), 2026-12-21';
const DESIGN = '/home/dev/forge-local-docs/argument-tree/design-draft.md, 2026-12-21';

export const TREE_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'a message answered without its branch read, and a question already open asked again',
    card: 'POST /api/conversations/:id/tree/place',
    source: SIDCRM,
    situation:
      'A person writes in a room where the agent asked them something two hours ago and got no answer',
    bad: 'the agent answered from the message alone and asked the same question again',
    good: 'read the message’s branch first, see the open ask on it, place the message against that point and wait',
    teaches: [
      /read its main branch/i,
      /an earlier or a later branch/i,
      /Answering a message without reading its branch first/i,
    ],
  },
  {
    name: 'a person asked a second time while the first question was still open',
    card: 'POST /api/conversations/:id/tree/asks',
    source: SIDCRM,
    situation:
      'The agent is about to ask a person for the same layout choice it asked them earlier',
    bad: 'the same question went to the same person twice, two hours apart',
    good: 'look up the precedents, reserve the slot, and when it is refused naming the earlier ask, wait for that answer',
    teaches: [
      /looked up the precedents/i,
      /Reserve before you send/i,
      /TREE_ASK_OUTSTANDING naming the earlier ask and its time: wait for it, or name the point in `node`/i,
      /a different matter now, send `opensPoint: true`/i,
    ],
  },
  {
    name: 'a reworded question to a person already waiting, sent with no point named',
    card: 'POST /api/conversations/:id/tree/asks',
    source: SIDCRM,
    situation:
      'The agent words the earlier question differently and reserves a slot for the same person with no node',
    bad: 'the reworded question passed the check and reached the person a second time',
    good: 'read the refusal naming the earlier ask, wait for that answer, and name a node only for a different question',
    teaches: [
      /any of your project in this room when you name no `node`/i,
      /No node and none outstanding, or `opensPoint: true`, opens its own point/i,
    ],
  },
  {
    name: 'a question sent where a precedent or a low-impact reading would have decided it',
    card: 'POST /api/conversations/:id/tree/asks',
    source: `${DESIGN}, owner addition 21:06Z (1TVQFPiK): fewer questions from decision history`,
    situation:
      'A person has already ruled on a case of this kind, and the agent prepares to ask about the next one',
    bad: 'the agent asked a person to decide again what they had decided for the same kind of choice',
    good: 'act on the covering precedent and report the result citing it; where none covers a low-impact reversible case, do it and state the assumption; ask only about money, credentials, irreversible production acts or direction',
    teaches: [
      /precedent lookup/i,
      /A question remains only for money, credentials, an irreversible production act or direction/i,
      /decided on a precedent or on your reading, with the assumption stated/i,
    ],
  },
  {
    name: 'an ask posted and never marked sent',
    card: 'POST /api/conversations/:id/tree/asks/:askId/sent',
    source: `${DESIGN}: a slot is reserved before the question is sent and learns it went out`,
    situation: 'The agent reserved a slot and posted the question in the room',
    good: 'mark the ask sent with the transcript message that carried it',
    teaches: [/mark it sent with `message` naming your own reply/i],
  },
  {
    name: 'an answered ask left outstanding',
    card: 'POST /api/conversations/:id/tree/asks/:askId/settle',
    source: `${DESIGN}: an ask waiting on a person frees its slot only when settled`,
    situation: 'The person answered the question, and the agent replied to the answer',
    bad: 'the ask stayed outstanding and refused the next honest question to that person',
    good: 'settle it answered with the answering message and record the decision in the same turn',
    teaches: [
      /settle it `answered` with the answering message/i,
      /record the decision in the same turn/i,
    ],
  },
  {
    name: 'a decision that stood flipped by a later message in another room',
    card: 'POST /api/conversations/:id/tree/decisions',
    source: SIDCRM,
    situation: 'A later message in another room sounds like it reverses a layout a person approved',
    bad: 'the agent acted on the later message and flipped the decision',
    good: 'read the decisions, follow the one that stands, and ask the person who decided before changing it',
    teaches: [
      /it holds until the right person replaces it/i,
      /Acting against a decision that stands/i,
    ],
  },
  {
    name: 'a person reversed a decision the agent made and nothing counted it',
    card: 'POST /api/conversations/:id/tree/decisions',
    source: `${DESIGN}: person-reversals of what the agent decided are the gate to replace the room notebook`,
    situation:
      'The agent settled a case for a person on an assumption, and the person later gives another answer',
    bad: 'the agent recorded its own assumption as if the person had stated it, or replaced the standing decision without naming it',
    good: 'record the first as `basis: "assumption"` with the assumption in `conditions`, and the person\'s answer as `stated` with `replaces` naming it',
    teaches: [
      /`basis: "precedent"` or `basis: "assumption"`/i,
      /`replaces` set to the standing decision/i,
      /never record your choice as theirs/i,
    ],
  },
  {
    name: 'a closed point archived while a decision on it still stood',
    card: 'POST /api/conversations/:id/tree/nodes/:node/archive',
    source: `${DESIGN}, owner emphasis 21:10Z (pl9DUrf7): archive keeps old context out of the prompt, never the decision`,
    situation:
      'A closed point carries the decision a person made, and the room has been quiet for a week',
    good: 'mark it for the archive: it leaves the default read, the decision stands and still comes back, and an ask waiting on a person is never archived',
    teaches: [
      /touches no decision/i,
      /an ask waiting on a person is never archived/i,
      /fetches it when you judge you need it/i,
    ],
  },
];

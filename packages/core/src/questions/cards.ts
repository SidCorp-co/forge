// The capability cards of the question doors a run and a master call over REST (ISS-1251), beside
// their routes (`routes.ts`), keyed by the door as the published contract lists it and built into the
// door catalog by `mcp/rest-cards.ts`. Answering is the forge_questions door's (`questions.answer`),
// so its REST twin carries no second card. Written from the issue-flow and dispatch guides and from
// the asks, voids and refusals on forge's issues.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { PLAIN_DECISION_RULE } from '@forge/contracts/plain-decision';

export const QUESTION_REST_CARDS = {
  'POST /api/questions': {
    purpose: 'Asks a person a choice an issue waits on, with options and the one you recommend.',
    situations: [
      {
        when: 'your issue cannot go on without a business rule or a contract shape only a person decides',
        do: 'ask it about the requirement, feedback item or contract it belongs to, then park the issue on it; a new product expectation no requirement settles is asked with `product: true`, of the project’s named product decider alone (where it names none, of its owner, then its org owner), put to them in the project room or a direct message',
        watch: `\`plain\` is what the person decides from: ${PLAIN_DECISION_RULE}; \`product\` with nobody to ask is refused QUESTION_PRODUCT_DECIDER_UNNAMED`,
      },
      {
        when: 'the owner already ruled on it in his room: an act the room recorded as his linked account’s, or his message quoted',
        do: 'that is his word: act on it and record a decision citing his message; ask him again only for an irreversible step, real money or a credential; where the same matter is still parked here as an open question, name it on your post in his thread, `settles: { question, option? }` with his message in `answers`, and it settles the question as him, once',
        watch:
          'a post naming no message in `answers` is refused `SUPPORT_SETTLES_NEEDS_ANSWERS`, a choice with no `option` `SUPPORT_SETTLES_OPTION_REQUIRED`; a question already answered stays as it is',
      },
      {
        when: 'you would ask the owner for an account, a device or a human step',
        do: 'it is the owner’s own only where no other recorded holder has it and the seat you asked first could not do it: read the capability check first, and ask a holder it names where they are',
        watch:
          'such an ask is still taken; where a holder is on record its answer carries `holders`, naming who and how to ask them: withdraw it (`POST /api/questions/:id/void`) and go there',
      },
      {
        when: 'a choice is yours or your master’s to take under the project’s gate profile',
        do: 'decide it and record the decision on the item, or ask the master with blockerKind master_or_peer',
        watch: 'a routine question to a person is refused QUESTION_AGENT_DECIDES',
      },
      {
        when: 'the question belongs to another requirement, a feedback item or a contract, not the one your issue delivers, or stands on no issue',
        do: 'name it in `about`, always one object: `{"requirement":"REQ-n"}`, `{"feedback":null}` for the item your issue carries, `{"feedback":"FB-n"}`, or `{"contract":"<project>/<contract>"}`; on no issue, send `projectId` in place of `issueId`, with `about` naming the requirement by its key',
        watch:
          'a bare `REQ-n` or any other shape is refused `QUESTION_ABOUT_SHAPE`; an `about` naming nothing `QUESTION_ABOUT_UNKNOWN`, `QUESTION_ABOUT_NO_REQUIREMENT` or, with no feedback item or several, `QUESTION_ABOUT_NO_FEEDBACK`; on no issue `{"requirement":null}` names nothing, no `about` is refused `QUESTION_SUBJECT_REQUIRED`, no `projectId` `QUESTION_PROJECT_REQUIRED`',
      },
      {
        when: 'your issue already waits on a merge mark or a design decision',
        do: 'let that wait answer it: a question is not asked on top of it',
        watch:
          'an ask there is refused `QUESTION_ABOUT_ON_MERGE_WAIT` or `QUESTION_ABOUT_ON_DESIGN_WAIT`',
      },
    ],
    practice: [
      'about is one object, `{"requirement":null}` for the requirement your issue delivers; the answer is recorded on that item as a decision.',
      'Ask, then park without `needs` and the park waits on the question; or, asked in words, park once with `needs` and the same `about`.',
      'Recommend one option and say why in plain words; the person answers by one click. Ask a matter once, here: a chat post is this question’s rendering, and the person’s chat reply settles it (the receiver places it as the answer).',
    ],
    example: {
      issueId: '6f1c2a0e-5b7d-4c1e-9a3f-2d8e4b6c7a10',
      prompt: 'May a customer reorder an item that is out of stock?',
      options: [
        {
          id: 'skip',
          label: 'Reorder the rest',
          authority: 'writer',
          bindsTo: 'project',
          executedBy: 'agent',
        },
        {
          id: 'block',
          label: 'Refuse the reorder',
          authority: 'writer',
          bindsTo: 'project',
          executedBy: 'agent',
        },
      ],
      recommendedOptionId: 'skip',
      about: { requirement: null },
    },
    // ISS-583 / FB-149 and QUESTION_ABOUT_SHAPE: asks sent `about: "REQ-n"`; QUESTION_AGENT_DECIDES
    // (questions/owed.ts) answers asks of the owner for what the agent decides (decision-authority)
    redFlag:
      'Asking the owner a routine choice, or parking the issue on prose with no question behind it.',
    family: 'issue-order',
    audience: ['run', 'master'],
    scenarios: [
      'a routine choice asked of the owner, `about` sent as a bare key: QUESTION_ABOUT_SHAPE',
      'the Google-connect choice put to the owner: two options, a recommendation',
    ],
  },
  'POST /api/questions/:id/product-decider': {
    purpose: 'Re-routes an open question a person owes to the project’s named product decider.',
    situations: [
      {
        when: 'an open question waits on a member who is not the project’s product decider and the answer is a product choice',
        do: 'route it as a project admin: it is then owed by the decider, Needs you and the reminders name them, and it is put to them where they read it',
        watch:
          'a question already answered or voided is refused QUESTION_NOT_OPEN, one owed by an agent QUESTION_SHAPE_INVALID, and a project with nobody to stand for it QUESTION_PRODUCT_DECIDER_UNNAMED',
      },
    ],
    practice: [
      'The question keeps its rounds and its history; only who owes the answer changes, so nothing is voided or asked again.',
    ],
    example: {},
    redFlag: 'Voiding a product question and asking it again to move it to the decider.',
    family: 'issue-order',
    audience: ['master'],
    scenarios: ['a product question left on a person who is not the decider: ISS-1978'],
  },
  'POST /api/questions/:id/void': {
    purpose: 'Withdraws an open question that no longer needs an answer, saying why.',
    situations: [
      {
        when: 'a question you asked was settled another way, or its issue moved on without it',
        do: 'void it with the reason, so it leaves the person’s list',
      },
      {
        when: 'a post of yours already put the question to its person but named nothing in `asks`, made before the question was filed included',
        do: 'keep it open and record that post as its ask: `POST /api/projects/:id/support/master-posts/:messageId/asks` with `{ asks: <question id> }`; the brief then lists it asked, not to put again',
      },
    ],
    practice: ['Void only your own or your project’s question; an answered one is history.'],
    example: { reason: 'Settled by REQ-12 r3, which the owner agreed on 2026-11-07.' },
    // forge: 2 of 25 voids refused
    redFlag: 'Voiding a question a person still owes, to make the board read empty.',
    family: 'issue-order',
    audience: ['master', 'run'],
    scenarios: ['a question the work settled, left for the owner to click'],
  },
  'PUT /api/questions/:id/plain': {
    purpose: 'Writes the plain summary a person reads before deciding an open question.',
    situations: [
      {
        when: 'an open question of your project reads "No summary" where its person decides',
        do: 'write at most three plain lines: what changes for the user, why now, what you recommend',
      },
    ],
    practice: [
      'In the project’s content language; name each choice by its outcome, never by an ISS-, REQ- or BC- key.',
    ],
    example: {
      plain:
        'Customers could reorder in one tap.\nIt waits on your choice for out-of-stock items.\nWe recommend reordering the rest.',
    },
    redFlag: 'Writing ids, codes or table names in the plain summary a person decides from.',
    family: 'issue-order',
    audience: ['master'],
    scenarios: ['an open question reading “No summary” where its person decides'],
  },
} satisfies Record<string, CapabilityCardBody>;

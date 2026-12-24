import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';

export const TREE_ACT_CARDS = {
  tree: {
    purpose:
      'Places the messages you read in the thread’s tree, reserves an ask before you question a person, and records a decision.',
    situations: [
      {
        when: 'a message you read carries `tree: { room, message, placed: false }`',
        do: 'place it with support.tree { thread, door: "place", payload: { message: <tree.message>, acts: [...] } }, in your own words, before you answer it or stay silent on it',
        watch:
          'with `receiverPlacing` the receiver is still placing it: answer, leave it, until `receiverFailed`; a silence on a message the tree does not hold is refused TREE_MESSAGE_NOT_PLACED',
      },
      {
        when: 'you are about to ask a person something',
        do: 'reserve it first with door "ask"; a point already waiting on that person refuses a second ask of them by name',
      },
      {
        when: 'a person decides, or you settle an action the room asked for, or a person says how something should be ("X should be Y")',
        do: 'record it with door "decision", so a later message does not reverse it unseen, and place the wait for whoever owes the work beside it: a directive is both rows, never the wait alone; read a branch or the precedents with doors "branch" and "precedents"',
      },
      {
        when: 'the turn lists open product questions of the thread and a person’s message answers one or several, in any order or all in one post',
        do: 'settle each by the message as you place it: `place` with `answers: [{ question: <its id>, option? }]` beside `acts` (the placement IS the answer), or later with door "answer", payload { question: <its id>, message: <the message id>, option? }; a question the message does not answer stays open, and you say which in your reply',
        watch:
          'a text question records the person’s message as written, never your reading of it; a refusal names why nothing was recorded',
      },
      {
        when: 'a person complains about the room’s agent, in any wording, or says the answer was given already',
        do: 'record it in the same turn with door "incident", payload { signal: "complaint" | "answer_already_given", messages: [<the id of the message you read>] }; the agent’s own ask posted twice is signal "question_repeated" with its posts, oldest first',
        watch:
          'recording an incident refuses nothing and stops nothing: the binding owner is told, and a message that is the agent’s own, or no line of this room, is refused by name',
      },
    ],
    practice: [
      'The payload is the same request the REST door takes (guide `channel-tree`); a refusal names its own TREE_ code and what to send.',
    ],
    example: {
      thread: '86aGqsokzYezYNdvF',
      door: 'place',
      payload: {
        message: '5b8e3d10-4c72-4f9a-b1e6-7a2d9c0f3e44',
        acts: [{ act: 'open', kind: 'question', statement: 'Whether order 123 shipped' }],
      },
    },
    redFlag:
      'Staying silent on a message, or asking a person again, with no placement in the tree: the next turn cannot see what you understood or whom you asked.',
    family: 'room.facts',
    audience: ['bot'],
    scenarios: ['a room agent asks a person again what its own tree already holds the answer to'],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;

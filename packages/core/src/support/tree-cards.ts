// The capability card of a room agent's tree act (ISS-2041, REQ-143): the room's own session reaches the
// tree its thread's conversation holds, because a session holds no role the REST doors would admit.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';

export const TREE_ACT_CARDS = {
  tree: {
    purpose:
      'Places the messages you were handed in the thread’s tree, reserves an ask before you question a person, and records a decision.',
    situations: [
      {
        when: 'a message you were handed carries `tree: { room, message, placed: false }`',
        do: 'place it with support.tree { thread, door: "place", payload: { message: <tree.message>, acts: [...] } }, in your own words, before you answer it or stay silent on it',
        watch:
          'a silence on a message the tree does not hold is refused TREE_MESSAGE_NOT_PLACED; a reply is never held back',
      },
      {
        when: 'you are about to ask a person something',
        do: 'reserve it first with door "ask"; a point already waiting on that person refuses a second ask of them by name',
      },
      {
        when: 'a person decides, or you decide an action the room handed you',
        do: 'record it with door "decision", so a later message does not reverse it unseen; read a branch or the precedents with doors "branch" and "precedents"',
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

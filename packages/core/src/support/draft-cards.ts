// The capability card of a room agent's check of a draft before it posts (ISS-1732). Written from the
// replies the audit counted after the fact: past 3 lines in an operations room, and a second post inside
// the thread's fifteen minutes, each caught only once posted.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';

export const DRAFT_ACT_CARDS = {
  draft_check: {
    purpose: "Checks a draft's shape and post budget before you post.",
    situations: [
      {
        when: 'you have a reply drafted and are about to call support.reply',
        do: 'check it first with support.draft_check { thread, draft }; shorten what it flags, fold a second post into your next answer, edit your last post where this only corrects it, or hold it, then post',
        watch:
          'it refuses nothing and keeps nothing, and the budget it reads is this thread only; the audit still scores the posted reply',
      },
    ],
    practice: [
      'Send the reply exactly as you would post it; the lines it counts are the ones a person reads.',
      'Name the pictures the post attaches in `attached`: a screen with no marked screenshot, or a flow with no diagram or table, is named.',
      'In an operations room a reply is its outcome or ask in the first line and at most 3 lines; one post per 15 minutes in a thread unless the person wrote again.',
    ],
    example: {
      thread: '86aGqsokzYezYNdvF',
      draft: 'Done: the fix is live.\nNothing else is open.',
    },
    // operations room, 2026-12: replies past 3 lines and a second post inside 15 minutes, found by the audit only after they posted (ISS-1732)
    redFlag:
      'Posting a reply past 3 lines in an operations room, or a second post inside the thread 15 minutes, without having checked the draft first.',
    family: 'room.facts',
    audience: ['bot'],
    scenarios: ['a room agent posts a five-line reply in an operations room without checking it'],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;

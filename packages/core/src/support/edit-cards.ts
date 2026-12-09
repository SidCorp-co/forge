// The capability card of a room agent's edit of its own post (ISS-1535, REQ-111; owner 2026-12-03:
// "a correction of its own earlier post edits that post"). Written from the case that made it: the
// room agents posted 306 turns' worth of follow-ups in 48 hours, a correction each time as a new
// message beside the one it corrected.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';
import { SUPPORT_EDIT_WINDOW_MINUTES } from './edit-tool.js';

export const EDIT_ACT_CARDS = {
  edit: {
    purpose:
      'Replaces the words of your own earlier post in place, to fix a typo or a wrong word; a new question or a change of state is a new post, never an edit.',
    situations: [
      {
        when: 'what you posted needs correcting or completing, and a person has not written since',
        do: 'support.edit { thread, message, text }: message is the messageId support.reply gave back, text the whole post as it should now read',
        watch:
          'only your own reply in your own group is taken; the chat server may refuse an edit, and the refusal says why and leaves the post as it was',
      },
    ],
    practice: [
      'A post is edited while it is the latest word; once the person answered, answer them.',
      'A question, a choice or a change of state goes out as a NEW message: an edit notifies nobody, so the person never learns it is there. An edit that adds one is flagged in its result and on the room record.',
      `An edit corrects only your own most recent post, within ${SUPPORT_EDIT_WINDOW_MINUTES} minutes of posting it, and never carries new facts: an edit notifies nobody and keeps the old time, so anything new, such as the facts of a tell, is a new post.`,
    ],
    example: {
      thread: '86aGqsokzYezYNdvF',
      message: 'Hx3kQp9mZt2LrWv8d',
      text: 'The export now keeps the size column. Re-run it from Products.',
    },
    redFlag: 'A second post that begins "correction" beside the one it corrects.',
    family: 'room.answer',
    audience: ['bot'],
    scenarios: ['a correction posted as a new message beside the post it corrects'],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;

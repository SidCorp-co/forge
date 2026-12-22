import type { TaughtGuide } from './types.js';

export const ROOM_REPLY_GUIDE: TaughtGuide = {
  slug: 'room-reply',
  audience: 'agent',
  title: 'Room reply: short, visual, once per matter',
  index: {
    gives: 'the shape of a room post: outcome, ask, picture',
    when: 'you write a post to a room',
  },
  summary:
    'How every room agent and project master writes to a room: the outcome first in at most five lines, one block for a question with a recommendation, a marked picture for a screen and a diagram for a flow.',
  version: 1,
  taught: true,
};

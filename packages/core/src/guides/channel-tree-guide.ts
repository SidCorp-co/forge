import type { TaughtGuide } from './types.js';

export const CHANNEL_TREE_GUIDE: TaughtGuide = {
  slug: 'channel-tree',
  audience: 'agent',
  title: 'The room’s tree: read the branch, look up a precedent, keep old context out',
  index: {
    gives: 'a room’s tree: branch, precedents, archive',
    when: 'you answer a person in a room',
  },
  summary:
    'How an agent answering a room works with its argument tree: read the message’s branch before answering and choose yourself whether to read another, look up the decisions already made before any question to a person, and archive what is closed.',
  version: 1,
  doors: [
    'POST /api/conversations/:id/tree/place',
    'POST /api/conversations/:id/tree/asks',
    'POST /api/conversations/:id/tree/asks/:askId/sent',
    'POST /api/conversations/:id/tree/asks/:askId/settle',
    'POST /api/conversations/:id/tree/decisions',
    'POST /api/conversations/:id/tree/nodes/:node/archive',
  ],
  taught: true,
};

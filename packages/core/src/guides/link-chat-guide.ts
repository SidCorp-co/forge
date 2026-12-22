import type { TaughtGuide } from './types.js';

export const LINK_CHAT_GUIDE: TaughtGuide = {
  slug: 'link-chat-account',
  audience: 'agent',
  title: 'Linking a chat account to a Forge account',
  index: { gives: 'linking a Rocket.Chat account', when: 'a person asks to link chat' },
  summary:
    'Who can link a Rocket.Chat account to a Forge user, the steps, what the person sees, how to check it worked, and what to tell them when it fails.',
  version: 4,
  taught: true,
};

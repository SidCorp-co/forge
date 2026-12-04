// What a room agent's reply draws beside its words on Rocket.Chat (ISS-1562): a record's card, and
// the buttons of a decision. Core only lays out what the agent gave, in the shape the chat server
// documents for `chat.postMessage`; the words, the state and the options are the agent's, and the
// card's words are screened with the reply's. No UI Kit block and no poll: both need an App.

import type { supportReplyCardSchema } from '@forge/contracts/support';
import type { z } from 'zod';
import type { RocketChatAttachment } from '../integrations/rocketchat/index.js';

export type ReplyCard = z.infer<typeof supportReplyCardSchema>;
type Tone = NonNullable<ReplyCard['tone']> | 'neutral';

const COLOUR: Record<Tone, string> = {
  done: '#2e9d57',
  active: '#2f6fd6',
  waiting: '#d9a21b',
  blocked: '#d64545',
  neutral: '#8a8f98',
};

/** The tone an English state word reads as; the agent sets `tone` for any other language. */
const STATE_WORDS: readonly [Exclude<Tone, 'neutral'>, RegExp][] = [
  ['blocked', /\b(blocked|failed|refused|rejected|reopened?|stuck|broken|dropped)\b/i],
  ['done', /\b(shipped|released|live|closed|done|merged|approved|resolved|fixed|delivered)\b/i],
  ['waiting', /\b(waiting|on hold|review|pending|needs?|question|queued|draft)\b/i],
  ['active', /\b(open|in progress|progress|building|testing|started|working|planned)\b/i],
];

export function toneOf(card: Pick<ReplyCard, 'state' | 'tone'>): Tone {
  if (card.tone) return card.tone;
  return STATE_WORDS.find(([, re]) => re.test(card.state))?.[0] ?? 'neutral';
}

/** Every string the card shows, as one block, so the screen reads the card's words as it reads the reply's. */
export function cardWords(card: ReplyCard): string {
  return [
    card.key ? `${card.key} ${card.title}` : card.title,
    card.state,
    card.owner ?? '',
    ...(card.fields ?? []).flatMap((f) => [f.title, f.value]),
  ]
    .filter(Boolean)
    .join('\n');
}

/** The card as a documented attachment: colour by state, title linked, state and owner as short fields. */
export function cardAttachment(card: ReplyCard): RocketChatAttachment {
  return {
    color: COLOUR[toneOf(card)],
    title: card.key ? `${card.key} · ${card.title}` : card.title,
    ...(card.link ? { title_link: card.link } : {}),
    fields: [
      { title: 'State', value: card.state, short: true },
      ...(card.owner ? [{ title: 'Owner', value: card.owner, short: true }] : []),
      ...(card.fields ?? []).map((f) => ({
        title: f.title,
        value: f.value,
        short: f.short ?? true,
      })),
    ],
    collapsed: false,
  };
}

/** The numbered line a choice is typed as, which its button posts when pressed. */
export const choiceLine = (n: number, label: string): string => `${n}. ${label}`;

/** The options as `msg_in_chat_window` buttons: a press posts the numbered line as the presser. */
export function choiceAttachment(choices: readonly string[]): RocketChatAttachment {
  return {
    actions: choices.map((label, i) => ({
      type: 'button',
      text: label,
      msg: choiceLine(i + 1, label),
      msg_in_chat_window: true,
      msg_processing_type: 'sendMessage',
    })),
  };
}

export function replyAttachments(input: {
  card?: ReplyCard | undefined;
  choices?: readonly string[] | undefined;
}): RocketChatAttachment[] {
  return [
    ...(input.card ? [cardAttachment(input.card)] : []),
    ...(input.choices ? [choiceAttachment(input.choices)] : []),
  ];
}

/**
 * Where the text does not list the options its buttons draw, said back to the agent as a fact (a
 * phone or a client that draws no buttons shows only the text): never a refusal.
 */
export function choicesMissingInText(text: string, choices: readonly string[]): string[] {
  const lower = text.toLowerCase();
  return choices.filter((label, i) => {
    const numbered = new RegExp(`(^|\\n)\\s*\\*?${i + 1}[.)]`).test(text);
    return !(numbered && lower.includes(label.toLowerCase()));
  });
}

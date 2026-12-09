// What a thread holds around one member's message (ISS-1250, owner 2026-11-16): the thread's last
// lines before it, and what its writer said there earlier. The owner's
// ruling on what the epod master's post had just raised (16/11 02:18, then 02:21) was read as one
// about the agent's own settings: a warm session never sees a master's or Forge's post in its thread
// unless it reads the thread. Read on the agent's call (`asker`), never pushed into a turn; built
// from the thread's stored conversation, so nothing new is kept.

import { readMessages, type StoredConversationMessage } from '../conversations/index.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { mentionsIn } from './channel.js';

/** How many of the thread's lines before the message are handed. */
const RECENT_LINES = 6;
/** How many of the writer's own earlier lines, before those, are handed. */
const EARLIER_LINES = 5;
/** How far back the thread is read. */
const LINES_READ = 60;

export type ThreadLine = Pick<
  StoredConversationMessage,
  'role' | 'content' | 'authorLabel' | 'authorKey' | 'externalId'
>;

/** One line as the agent reads it: who said it (`bot` for any bot's post there) and what. */
export interface SaidLine {
  from: string;
  text: string;
}

/** Whom a post asked, and what the agent is told where another writes. */
export interface AskedSeat {
  seat: string;
  note: string;
}

export interface ThreadAround {
  /** The thread's last lines before the message, oldest first. */
  recent: SaidLine[];
  /** What the writer said earlier in the thread, before those, oldest first: their asks and rulings. */
  theirEarlier: SaidLine[];
}

/** The source label every member line carries inside its untrusted frame. */
export const SUPPORT_MEMBER_SOURCE = 'support group member';

/** The source a thread's bot post carries inside its frame: the session's own, or a master's (ISS-1425). */
export const THREAD_BOT_SOURCE = "a bot post in this thread, yours or another's";

// a member's line, and a bot's that may be a master's quoting one, are data, framed (ISS-1425)
const saidOf = (m: ThreadLine): SaidLine => ({
  from: m.role === 'user' ? (m.authorLabel ?? 'member') : 'bot',
  text: markUntrusted(m.content, {
    source: m.role === 'user' ? SUPPORT_MEMBER_SOURCE : THREAD_BOT_SOURCE,
  }),
});

/** The lines around `message` by `writer` (their chat account id), out of the thread's lines. */
export function aroundMessage(
  lines: readonly ThreadLine[],
  message: string,
  writer: string,
): ThreadAround {
  const at = lines.findIndex((m) => m.externalId === message);
  const before = (at < 0 ? lines : lines.slice(0, at)).filter(
    (m) => m.role !== 'system' && m.content.trim().length > 0,
  );
  return {
    recent: before.slice(-RECENT_LINES).map(saidOf),
    theirEarlier: before
      .slice(0, -RECENT_LINES)
      .filter((m) => m.role === 'user' && m.authorKey === writer)
      .slice(-EARLIER_LINES)
      .map(saidOf),
  };
}

/** The thread's lines, as far back as it is read. */
export const threadLines = (conversationId: string) => readMessages(conversationId, LINES_READ);

/**
 * Whom the thread's last bot post asked (ISS-1709): the one member it names with `@` where it puts a
 * question, until that member has written since. A message from anyone else is not their answer:
 * SidCRM, 2026-12-09, the owner was asked and the client's decider answered "a", which the room took
 * as deciding over the owner's own ruling. Null where the last post asked no one by name, the asked
 * wrote it, or has written since. The agent reads it with the message (`asker`), so it checks back.
 */
export function askedElsewhere(
  lines: readonly ThreadLine[],
  message: string,
  writer: { label: string | null },
): { seat: string; note: string } | null {
  const at = lines.findIndex((m) => m.externalId === message);
  const before = (at < 0 ? lines : lines.slice(0, at)).filter(
    (m) => m.role !== 'system' && m.content.trim().length > 0,
  );
  let lastBot = before.length - 1;
  while (lastBot >= 0 && (before[lastBot] as ThreadLine).role === 'user') lastBot -= 1;
  if (lastBot < 0) return null;
  const post = (before[lastBot] as ThreadLine).content;
  const named = [...new Set(mentionsIn(post).map((m) => m.toLowerCase()))];
  if (named.length !== 1 || !/\?/.test(post)) return null;
  const seat = named[0] as string;
  if (writer.label?.toLowerCase() === seat) return null;
  const answered = before
    .slice(lastBot + 1)
    .some((m) => m.role === 'user' && m.authorLabel?.toLowerCase() === seat);
  if (answered) return null;
  return {
    seat,
    note: `Your last post in this thread asked @${seat}, and this message is from ${writer.label ?? 'someone else'}: it is not @${seat}'s answer and decides nothing that question held. Say so plainly, and check back with @${seat} in a new message.`,
  };
}

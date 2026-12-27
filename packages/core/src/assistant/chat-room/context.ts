/**
 * ISS-609 — conversation-context seeding + the bounded `rocketchat_history` chat tool. A turn is
 * SEEDED with the last ~20 room messages (plus the full thread when threaded); deeper recall
 * is agentic — the model gets `rocketchat_history` (50 msgs/call, 3 calls/turn) and decides itself.
 */

import type { ChatTool } from '../../integrations/llm/index.js';
import {
  buildMessagePermalink,
  describeHistoryFailure,
  fetchMessage,
  fetchMessagesBeside,
  fetchRoomHistory,
  fetchThreadMessages,
  isHistoryFailure,
  type RocketChatRestAuth,
  type RocketChatRestMessage,
} from '../../integrations/rocketchat/index.js';
import type { CallToolResult } from '../../lib/tool-result.js';
import { type ChatToolset, toolError } from '../tools/mcp-adapter.js';

export const HISTORY_TOOL_NAME = 'rocketchat_history';
const SEED_MESSAGE_COUNT = 20;
const HISTORY_MAX_PER_CALL = 50;
const HISTORY_MAX_CALLS_PER_TURN = 3;
/** Per-message + whole-block caps so a pasted log can't blow up the prompt. */
const MESSAGE_CHAR_CAP = 600;
const BLOCK_CHAR_CAP = 10_000;

function clip(s: string, cap: number): string {
  return s.length > cap ? `${s.slice(0, cap)}… [truncated]` : s;
}

/** A quote-reply (`[ ](…?msg=<id>)`) embeds only the parent's `msg` snippet and loses its attachments; these ids let the seed fetch the referenced messages in full. */
const QUOTED_MSG_ID_RE = /\?msg=([A-Za-z0-9]+)/g;
const MAX_QUOTED_FETCHES = 3;

function extractQuotedMessageIds(
  texts: Array<string | undefined>,
  exclude: ReadonlySet<string>,
): string[] {
  const ids: string[] = [];
  for (const text of texts) {
    if (!text) continue;
    for (const match of text.matchAll(QUOTED_MSG_ID_RE)) {
      const id = match[1] as string;
      if (!exclude.has(id) && !ids.includes(id)) ids.push(id);
      if (ids.length >= MAX_QUOTED_FETCHES) return ids;
    }
  }
  return ids;
}

/** Render REST messages as `[user]: text` lines (oldest first), dropping system messages, the bot's own replies unless `includeBot`, empty bodies and the messages that triggered this turn. Null when nothing remains. */
function formatConversationLines(
  messages: RocketChatRestMessage[],
  opts: { botUserId: string; excludeMessageIds?: readonly string[]; includeBot?: boolean },
): string | null {
  const excluded = new Set(opts.excludeMessageIds ?? []);
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const m of messages) {
    if (m.isSystem || (m.userId === opts.botUserId && !opts.includeBot)) continue;
    if (excluded.has(m.id) || seen.has(m.id)) continue;
    if (!m.text.trim()) continue;
    seen.add(m.id);
    lines.push(`[${m.username}]: ${clip(m.text.trim(), MESSAGE_CHAR_CAP)}`);
  }
  if (lines.length === 0) return null;
  let block = lines.join('\n');
  if (block.length > BLOCK_CHAR_CAP)
    block = `… [older messages truncated]\n${block.slice(-BLOCK_CHAR_CAP)}`;
  return block;
}

/** Seed context for one turn: last {@link SEED_MESSAGE_COUNT} room messages plus the full thread when threaded. Best-effort — a fetch failure degrades to null. */
export async function buildConversationContext(
  auth: RocketChatRestAuth,
  opts: {
    rid: string;
    tmid?: string | undefined;
    /** The messages this turn was triggered by, newest last; excluded from the seed. */
    excludeMessageIds: readonly string[];
    /** The triggering text — scanned for quote-links so the quoted
     *  messages can be fetched in full. */
    triggerText?: string | undefined;
  },
): Promise<string | null> {
  const newest = opts.excludeMessageIds[opts.excludeMessageIds.length - 1];
  try {
    const [room, thread, threadRoot, permalink] = await Promise.all([
      fetchRoomHistory(auth, opts.rid, { count: SEED_MESSAGE_COUNT }),
      opts.tmid
        ? fetchThreadMessages(auth, opts.tmid, HISTORY_MAX_PER_CALL).then((r) => r ?? [])
        : Promise.resolve([]),
      opts.tmid ? fetchMessage(auth, opts.tmid) : Promise.resolve(null),
      newest || opts.tmid
        ? buildMessagePermalink(auth, opts.rid, opts.tmid ?? (newest as string)).catch(() => null)
        : Promise.resolve(null),
    ]);
    const quotedIds = extractQuotedMessageIds(
      [opts.triggerText, threadRoot?.text, ...thread.map((t) => t.text)],
      new Set([...opts.excludeMessageIds, ...(opts.tmid ? [opts.tmid] : [])]),
    );
    const quoted = (await Promise.all(quotedIds.map((id) => fetchMessage(auth, id)))).filter(
      (q): q is RocketChatRestMessage => q !== null,
    );

    const unread = isHistoryFailure(room)
      ? `The room's recent messages could not be read (${describeHistoryFailure(room)}); they are not shown, not absent.`
      : null;
    const roomBlock = formatConversationLines(isHistoryFailure(room) ? [] : room, {
      botUserId: auth.userId,
      excludeMessageIds: opts.excludeMessageIds,
    });
    const threadMessages = threadRoot ? [threadRoot, ...thread] : thread;
    // The bot's earlier replies in the thread are part of the dialogue.
    const threadBlock = formatConversationLines(threadMessages, {
      botUserId: auth.userId,
      excludeMessageIds: opts.excludeMessageIds,
      includeBot: true,
    });
    const quotedBlock = formatConversationLines(quoted, {
      botUserId: auth.userId,
      includeBot: true,
    });
    // Thread first — it is what the user is talking about; the room stream is
    // background and often webhook noise.
    const parts = [
      unread,
      permalink &&
        `Permalink to this conversation (cite it as the source when you record Feedback or a Requirement): ${permalink}`,
      threadBlock &&
        `The message was posted INSIDE A THREAD — the thread below (root message first) is what the user is referring to:\n${threadBlock}`,
      quotedBlock &&
        `Full content of the message(s) QUOTED in the conversation (the quote itself only carries a snippet):\n${quotedBlock}`,
      roomBlock &&
        (threadBlock
          ? `Recent channel messages (background only — may be unrelated to the thread):\n${roomBlock}`
          : `Recent channel messages (oldest first):\n${roomBlock}`),
    ].filter((part): part is string => Boolean(part));
    return parts.length > 0 ? parts.join('\n\n') : null;
  } catch {
    return null;
  }
}

/** Page back through THIS room's history; `rid` is pinned server-side and calls are capped per turn. */
export function buildRocketChatHistoryToolset(auth: RocketChatRestAuth, rid: string): ChatToolset {
  const tool: ChatTool = {
    type: 'function',
    function: {
      name: HISTORY_TOOL_NAME,
      description: `Page back through older messages in THIS Rocket.Chat room (the recent messages are already in your context). Use when the discussion references older matter before concluding. Returns up to ${HISTORY_MAX_PER_CALL} messages oldest-first; pass "before" (an ISO timestamp, e.g. the oldest you have seen) to go further back. Max ${HISTORY_MAX_CALLS_PER_TURN} calls per turn.`,
      parameters: {
        type: 'object',
        properties: {
          before: {
            type: 'string',
            description: 'Only return messages older than this ISO timestamp.',
          },
          count: {
            type: 'number',
            description: `How many messages (1-${HISTORY_MAX_PER_CALL}, default ${HISTORY_MAX_PER_CALL}).`,
          },
        },
      },
    },
  };

  let calls = 0;
  async function execute(name: string, argsJson: string): Promise<CallToolResult> {
    if (name !== HISTORY_TOOL_NAME) return toolError(`unknown tool "${name}"`);
    calls += 1;
    if (calls > HISTORY_MAX_CALLS_PER_TURN) {
      return toolError(
        `rocketchat_history is capped at ${HISTORY_MAX_CALLS_PER_TURN} calls per turn — answer with what you have`,
      );
    }
    const read = readToolArgs<{ before?: string; count?: number }>(argsJson);
    if ('error' in read) return toolError(read.error);
    const args = read.args;
    const count = Math.min(
      Math.max(1, typeof args.count === 'number' ? Math.floor(args.count) : HISTORY_MAX_PER_CALL),
      HISTORY_MAX_PER_CALL,
    );
    const messages = await fetchRoomHistory(auth, rid, {
      count,
      before: typeof args.before === 'string' ? args.before : undefined,
    });
    if (isHistoryFailure(messages)) {
      return toolError(
        `this room's history could not be read: ${describeHistoryFailure(messages)}`,
      );
    }
    const page = {
      messages: messages
        .filter((m) => !m.isSystem && m.text.trim().length > 0)
        .map((m) => ({ ts: m.ts, user: m.username, text: clip(m.text, MESSAGE_CHAR_CAP) })),
      oldestTs: messages[0]?.ts ?? null,
    };
    return { content: [{ type: 'text', text: JSON.stringify(page) }] };
  }

  return { tools: [tool], execute, ranAs: () => null };
}

/** A tool's JSON arguments as an object, or the refusal a caller is owed. */
function readToolArgs<T extends object>(argsJson: string): { args: T } | { error: string } {
  if (!argsJson.trim()) return { args: {} as T };
  let parsed: unknown;
  try {
    parsed = JSON.parse(argsJson);
  } catch {
    return { error: 'arguments were not valid JSON' };
  }
  if (parsed === null || typeof parsed !== 'object')
    return { error: 'arguments were not a JSON object' };
  return { args: parsed as T };
}

/** The quote-neighbour tool's bounds, every one enforced here and none by the model (ISS-1087). */
export const QUOTE_CONTEXT_TOOL_NAME = 'rocketchat_quote_context';
const QUOTE_TARGETS_PER_TURN = 2;
const QUOTE_NEIGHBOURS_EACH_SIDE = 2;
const QUOTE_MESSAGES_PER_TURN = 10;
const QUOTE_TOKENS_PER_TURN = 2000;
/** Replies fetched for a thread anchor; an anchor past this page is a stated limitation. */
const QUOTE_THREAD_PAGE = 50;

const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

interface QuoteNeighbourhood {
  before: RocketChatRestMessage[];
  after: RocketChatRestMessage[];
  limitation: string | null;
}

async function threadNeighbourhood(
  auth: RocketChatRestAuth,
  anchor: RocketChatRestMessage & { tmid: string },
): Promise<QuoteNeighbourhood> {
  const [root, replies] = await Promise.all([
    fetchMessage(auth, anchor.tmid),
    fetchThreadMessages(auth, anchor.tmid, QUOTE_THREAD_PAGE),
  ]);
  if (replies === null) {
    return {
      before: [],
      after: [],
      limitation:
        'the thread’s replies could not be read from the server, so the quoted message’s neighbours are missing',
    };
  }
  const thread = root ? [root, ...replies] : replies;
  const at = thread.findIndex((m) => m.id === anchor.id);
  if (at < 0) {
    return {
      before: [],
      after: [],
      limitation: `the quoted message lies beyond the first ${QUOTE_THREAD_PAGE} replies of its thread, so its neighbours could not be read`,
    };
  }
  const after = thread.slice(at + 1, at + 1 + QUOTE_NEIGHBOURS_EACH_SIDE);
  const limits: string[] = [];
  if (!root && at < QUOTE_NEIGHBOURS_EACH_SIDE)
    limits.push(
      'the thread’s root could not be read, so what stood before its first replies is missing',
    );
  if (replies.length >= QUOTE_THREAD_PAGE && after.length < QUOTE_NEIGHBOURS_EACH_SIDE)
    limits.push(
      `the thread was read to its first ${QUOTE_THREAD_PAGE} replies and the quoted message sits at the end of that page, so later replies may be missing`,
    );
  return {
    before: thread.slice(Math.max(0, at - QUOTE_NEIGHBOURS_EACH_SIDE), at),
    after,
    limitation: limits.length ? limits.join('; ') : null,
  };
}

async function roomNeighbourhood(
  auth: RocketChatRestAuth,
  anchor: RocketChatRestMessage,
  rid: string,
): Promise<QuoteNeighbourhood> {
  const [before, after] = await Promise.all([
    fetchMessagesBeside(auth, rid, anchor.ts, 'before', QUOTE_NEIGHBOURS_EACH_SIDE),
    fetchMessagesBeside(auth, rid, anchor.ts, 'after', QUOTE_NEIGHBOURS_EACH_SIDE),
  ]);
  const refused = [before === null ? 'before' : null, after === null ? 'after' : null].filter(
    (s): s is 'before' | 'after' => s !== null,
  );
  return {
    before: before ?? [],
    after: after ?? [],
    limitation: refused.length
      ? `the room refused the read of the messages ${refused.join(' and ')} it, so that side is missing here rather than empty`
      : null,
  };
}

const shape = (m: RocketChatRestMessage) => ({
  id: m.id,
  user: m.username,
  ts: m.ts,
  text: clip(m.text, MESSAGE_CHAR_CAP),
});

/** The anchor, then its neighbours nearest first, kept while the turn's budget allows. */
function fitToBudget(
  anchor: RocketChatRestMessage,
  hood: QuoteNeighbourhood,
  messagesUsed: number,
  tokensUsed: number,
): { kept: RocketChatRestMessage[]; tokens: number; cut: boolean } {
  const ranked = [
    anchor,
    ...[...hood.before].reverse().flatMap((b, i) => (hood.after[i] ? [b, hood.after[i]] : [b])),
    ...hood.after.slice(hood.before.length),
  ] as RocketChatRestMessage[];
  const kept: RocketChatRestMessage[] = [];
  let tokens = 0;
  let cut = false;
  for (const m of ranked) {
    const cost = estimateTokens(clip(m.text, MESSAGE_CHAR_CAP));
    if (
      messagesUsed + kept.length >= QUOTE_MESSAGES_PER_TURN ||
      tokensUsed + tokens + cost > QUOTE_TOKENS_PER_TURN
    ) {
      cut = true;
      continue;
    }
    kept.push(m);
    tokens += cost;
  }
  return { kept, tokens, cut };
}

const QUOTE_CONTEXT_TOOL: ChatTool = {
  type: 'function',
  function: {
    name: QUOTE_CONTEXT_TOOL_NAME,
    description: `Read the two messages before and after a QUOTED message in THIS room (the quote itself is already in your context). Use when a quote like "this is still wrong" only makes sense with what was said around it. At most ${QUOTE_TARGETS_PER_TURN} quoted messages per turn and ${QUOTE_MESSAGES_PER_TURN} messages in total; neighbours' own quotes are not expanded.`,
    parameters: {
      type: 'object',
      properties: {
        messageId: {
          type: 'string',
          description: 'The id of the quoted message — the `msg=` value of its quote link.',
        },
      },
      required: ['messageId'],
      additionalProperties: false,
    },
  },
};

/**
 * Expand a quoted message to the two messages either side of it, bounded per turn.
 */
export function buildRocketChatQuoteContextToolset(
  auth: RocketChatRestAuth,
  rid: string,
): ChatToolset {
  const targets = new Set<string>();
  let messagesUsed = 0;
  let tokensUsed = 0;

  async function execute(name: string, argsJson: string): Promise<CallToolResult> {
    if (name !== QUOTE_CONTEXT_TOOL_NAME) return toolError(`unknown tool "${name}"`);
    const read = readToolArgs<{ messageId?: unknown }>(argsJson);
    if ('error' in read) return toolError(read.error);
    const messageId = typeof read.args.messageId === 'string' ? read.args.messageId.trim() : '';
    if (!messageId) return toolError(`${QUOTE_CONTEXT_TOOL_NAME} needs a \`messageId\``);
    if (!targets.has(messageId) && targets.size >= QUOTE_TARGETS_PER_TURN) {
      return toolError(
        `${QUOTE_CONTEXT_TOOL_NAME} is capped at ${QUOTE_TARGETS_PER_TURN} quoted messages per turn — answer with what you have`,
      );
    }
    if (messagesUsed >= QUOTE_MESSAGES_PER_TURN || tokensUsed >= QUOTE_TOKENS_PER_TURN) {
      return toolError(
        `${QUOTE_CONTEXT_TOOL_NAME} has spent its ${QUOTE_MESSAGES_PER_TURN}-message / ${QUOTE_TOKENS_PER_TURN}-token budget for this turn — answer with what you have`,
      );
    }
    targets.add(messageId);

    const anchor = await fetchMessage(auth, messageId);
    if (!anchor) {
      return toolError(`message ${messageId} was not found, or the bot cannot see it`);
    }
    if (anchor.rid !== rid) {
      return toolError(
        anchor.rid === undefined
          ? `the server did not say which room message ${messageId} is in, so it cannot be read as this room's`
          : `message ${messageId} is not in this room; only this room's messages can be expanded`,
      );
    }
    const hood = anchor.tmid
      ? await threadNeighbourhood(auth, { ...anchor, tmid: anchor.tmid })
      : await roomNeighbourhood(auth, anchor, rid);

    const fit = fitToBudget(anchor, hood, messagesUsed, tokensUsed);
    messagesUsed += fit.kept.length;
    tokensUsed += fit.tokens;
    const messages = fit.kept.sort((a, b) => a.ts.localeCompare(b.ts)).map(shape);
    const limitation =
      [
        hood.limitation,
        fit.cut
          ? `the neighbourhood was cut to fit this turn's budget of ${QUOTE_MESSAGES_PER_TURN} messages / ${QUOTE_TOKENS_PER_TURN} tokens`
          : null,
      ]
        .filter((l): l is string => l !== null)
        .join('; ') || null;
    const text = JSON.stringify({
      anchor: anchor.id,
      messages,
      ...(limitation ? { limitation } : {}),
    });
    return { content: [{ type: 'text', text }] };
  }

  return { tools: [QUOTE_CONTEXT_TOOL], execute, ranAs: () => null };
}

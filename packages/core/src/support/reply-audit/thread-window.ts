// The pure half of the reply audit's reading (ISS-1814, ISS-1815): the window of a thread the judge
// reads a reply against, what the judge reads of a reply's own words, and the reads around a reply those
// make. No database here, so a test runs the audit's own path with only the model replaced.

import {
  type JudgeModel,
  judgeFollowUpNews,
  judgeInferenceAsFact,
  judgeReplyLanguage,
} from '../semantic-judge.js';
import type { TurnReads } from './judge.js';

/** What the thread held before a reply: the agent's own earlier replies, and what people wrote after the first of them. */
export interface ThreadBefore {
  replies: string[];
  asked: string[];
}

const THREAD_BEFORE_CAP = 8;
/** The most rows of a thread the audit reads back to build the window. */
export const THREAD_ROWS_CAP = 60;

const textOf = (input: unknown): string => {
  const text = (input as { text?: unknown } | null)?.text;
  return typeof text === 'string' ? text : '';
};

/**
 * The window of a thread's rows (oldest first) the judge reads: the agent's latest replies, and what
 * members wrote after the first of them. The window never ends at a member's message, which was the cause
 * of FB-1113: a later message closed it, the earlier answer fell out, and a reply restating it read as a
 * first answer.
 */
export function threadWindow(
  rows: readonly { kind: string; actor?: string; input: unknown; at: Date }[],
): ThreadBefore {
  const replies = rows.filter((r) => r.kind === 'reply').slice(-THREAD_BEFORE_CAP);
  const first = replies[0];
  if (!first) return { replies: [], asked: [] };
  const asked = rows
    .filter((r) => r.kind === 'message_in' && (r.actor ?? 'member') === 'member' && r.at > first.at)
    .slice(0, THREAD_BEFORE_CAP)
    .map((r) => textOf(r.input))
    .filter((t) => t !== '');
  return { replies: replies.map((r) => textOf(r.input)), asked };
}

/**
 * What the semantic judge reads of a reply's own words (ISS-1814, ISS-1815): whether a follow-up carries
 * news against the agent's earlier replies and what people wrote since, whether it states an
 * inference as confirmed fact, and whether it keeps the language of the message it answers (null
 * where the thread holds none). The one place the audit asks, so a test of this is a test of the audit.
 */
export async function readingsOfWords(
  text: string,
  before: ThreadBefore,
  model: JudgeModel,
  answered: string | null = null,
): Promise<Pick<TurnReads, 'followUp' | 'inference' | 'language'>> {
  const inference = await judgeInferenceAsFact(text, model);
  const language = answered
    ? { language: { answered, read: await judgeReplyLanguage(text, answered, model) } }
    : {};
  if (before.replies.length === 0) return { inference, ...language };
  return {
    followUp: await judgeFollowUpNews(text, before.replies, model, before.asked),
    inference,
    ...language,
  };
}

/**
 * The reads around a reply from what its turn did (ISS-1440): a master's answer handed in the turn is
 * kept whether or not the turn also read something, because that check covers a claim the turn's own
 * read did not reach ("the release says shipped" read, "it works"); the reply says it as a dated
 * check of its own, never as the master's.
 */
export function turnReadsOf(input: {
  reads: readonly { kind: string; tool: string | null }[];
  acted: boolean;
  servedRead: boolean;
  masterAnswered: boolean;
  answeredBefore?: boolean;
  followUp?: TurnReads['followUp'] | undefined;
  inference?: TurnReads['inference'] | undefined;
  language?: TurnReads['language'] | undefined;
  earlierAt: Date | null;
}): TurnReads {
  const { reads, acted, servedRead, masterAnswered } = input;
  const read = reads.length > 0;
  return {
    thisTurn: read,
    earlierAt: read ? null : input.earlierAt,
    looked: reads.some((r) => r.tool === 'look'),
    handedOn: acted,
    masterAnswered,
    answeredBefore: input.answeredBefore ?? false,
    ...(input.followUp ? { followUp: input.followUp } : {}),
    ...(input.inference ? { inference: input.inference } : {}),
    ...(input.language ? { language: input.language } : {}),
    servedRead,
    behaviourRead: reads.some((r) => r.kind === 'diagnose' || r.tool === 'look'),
  };
}

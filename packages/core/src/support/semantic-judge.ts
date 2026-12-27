// The semantic judge of a room's replies (ISS-1534, ISS-1540; owner ruling 2026-12-04, REQ-117). The
// computational rules (`reply-metrics.ts:barBreaches`) read counts and no words; these four tests need a
// reading, so a model reads each reply (through the deployment's own chat port, `integrations/llm`, the
// path the release replay uses: no new library) and answers a verdict and a short reason per test:
// answer-first, only what the person needs, a visual when explaining a process or a screen, plain
// language. A reading that cannot be parsed is an error named, never a guessed pass. What the judge
// finds is observed and warned until the owner accepts a calibration (`semantic-judge-store.ts`); it
// never refuses or rewrites a reply.

import { createHash } from 'node:crypto';
import {
  SEMANTIC_REASON_MAX,
  SEMANTIC_TEST_NAMES,
  SEMANTIC_TESTS,
  type SemanticReadings,
} from '@forge/contracts/support-judge';
import { REPLY_RUBRIC } from '@forge/contracts/support-reply-audit';
import { completeOnce } from '../integrations/llm/index.js';

export type JudgeModel = (req: {
  system: string;
  user: string;
}) => Promise<{ ok: true; text: string; model: string } | { ok: false; why: string }>;

/** The model through the deployment's chat port: its own provider and egress policy apply. */
export const deploymentJudgeModel: JudgeModel = async ({ system, user }) => {
  const answer = await completeOnce(
    { surface: 'agent-session', what: "the semantic read of a room agent's reply" },
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { temperature: 0, signal: AbortSignal.timeout(60_000) },
  );
  return answer.ok
    ? { ok: true, text: answer.text, model: answer.model }
    : { ok: false, why: `${answer.miss}: ${answer.detail}` };
};

/** The judge's brief: the four tests, and the one shape its answer takes. */
export const JUDGE_SYSTEM = [
  'You grade one reply a support assistant posted to a person in a chat room. You read the reply and the figures given, and decide four tests, each pass or fail, each with a reason of at most one short sentence.',
  ...SEMANTIC_TEST_NAMES.map((t) => `- ${t}: ${SEMANTIC_TESTS[t]}`),
  'Judge what the reply is, never how long it is: a long reply that opens with the outcome and holds only what the person needs passes.',
  'Before visual_when_explaining, ask whether the reply explains a process or a screen. If it explains neither, that test is a pass and the number of pictures does not matter.',
  'For plain_language read only the words a person reads: a reply is not unplain for its length, its order or its layout.',
  `Answer with one JSON object only, no other text: {"answer_first":{"verdict":"pass"|"fail","reason":"..."},"only_what_needed":{...},"visual_when_explaining":{...},"plain_language":{...}}. A reason is at most ${SEMANTIC_REASON_MAX} characters and quotes nothing the reply says word for word.`,
].join('\n');

/**
 * The version of a judge text: a verdict is kept per reply and version, so a changed text reads a reply
 * again and the old verdict stays. A short hash of the whole served text, test sentences included.
 */
export const judgeTextVersion = (system: string = JUDGE_SYSTEM): string =>
  createHash('sha256').update(system).digest('hex').slice(0, 12);

/**
 * The brief for the door's one question (ISS-1565 c1): does a post only say work is under way, not done,
 * waiting or will report, with no result and no need? The definition is the `only_what_needed` test's own
 * sentence, so the judge's reading and the door's refusal never drift apart; the door reads this one
 * verdict, never the other three tests, so a long or off-topic post is no interim post.
 */
export const INTERIM_JUDGE_SYSTEM = [
  'You read one post a support assistant is about to send to a person in a chat room, in any language, and decide one thing: is it an interim post?',
  `The rule: ${SEMANTIC_TESTS.only_what_needed}`,
  'It IS interim when it reports no result and holds no need: it only says the work is under way, not done, waiting on someone, or that news will come, however it is worded, with or without a closing question that only asks the person to wait or agree.',
  'It is NOT interim when it gives a result (what was done, found, or why it cannot be done and what the person can do), when it is one short line that only acknowledges receipt, or when it asks one question for a fact only the person holds that the work cannot go on without.',
  'Answer with one JSON object only, no other text: {"interim":true|false,"reason":"..."}. The reason is at most one short sentence and quotes nothing the post says word for word.',
].join('\n');

/** The door's reading of one post: interim or not, or why no reading was made (never a guessed answer). */
export async function judgeInterimPost(
  text: string,
  model: JudgeModel = deploymentJudgeModel,
): Promise<{ ok: true; interim: boolean; reason: string } | { ok: false; why: string }> {
  const answered = await model({ system: INTERIM_JUDGE_SYSTEM, user: `The post:\n${text}` });
  if (!answered.ok) return { ok: false, why: answered.why };
  const start = answered.text.indexOf('{');
  const end = answered.text.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, why: 'the answer holds no JSON object' };
  try {
    const raw = JSON.parse(answered.text.slice(start, end + 1)) as {
      interim?: unknown;
      reason?: unknown;
    };
    if (typeof raw.interim !== 'boolean')
      return { ok: false, why: 'the answer has no interim true or false' };
    const reason =
      typeof raw.reason === 'string' ? raw.reason.trim().slice(0, SEMANTIC_REASON_MAX) : '';
    return { ok: true, interim: raw.interim, reason };
  } catch {
    return { ok: false, why: 'the answer is not valid JSON' };
  }
}

/**
 * The brief for the one exception to the interim door (ISS-1727): the person's latest message chases or
 * asks where the work stands, and the post answers it in one honest line of what is known or what they
 * must do. A bare "in progress" or "checking" with nothing known is still no answer.
 */
export const CHASE_ANSWER_JUDGE_SYSTEM = [
  'You read the latest message a person wrote in a chat room and the post a support assistant is about to send back, in any language, and decide one thing: does the post answer a chase?',
  'It DOES when the person asks where the work stands or presses for news, and the post is one short honest line that carries something known (what has been done, what the work waits for, what the person can do meanwhile, or when it is known).',
  'It does NOT when the person asked for no progress, or when the post only says it is being checked or is in progress with nothing known.',
  'Answer with one JSON object only, no other text: {"answersChase":true|false,"reason":"..."}.',
].join('\n');

/** True only where the post answers the person's chase; any failure to read is false, so the door's refusal stands. */
export async function judgeChaseAnswer(
  text: string,
  asked: string,
  model: JudgeModel = deploymentJudgeModel,
): Promise<boolean> {
  try {
    const answered = await model({
      system: CHASE_ANSWER_JUDGE_SYSTEM,
      user: `The person's latest message:\n${asked}\n\nThe post:\n${text}`,
    });
    if (!answered.ok) return false;
    const start = answered.text.indexOf('{');
    const end = answered.text.lastIndexOf('}');
    if (start < 0 || end <= start) return false;
    const raw = JSON.parse(answered.text.slice(start, end + 1)) as { answersChase?: unknown };
    return raw.answersChase === true;
  } catch {
    return false;
  }
}

/**
 * The brief for the reply audit's one_voice line (ISS-1819): a post in a thread the agent already answered
 * is a repeat only where it says nothing the earlier replies did not. A state change, a block, a slipped
 * promise or a result, however short or in whatever language ("Fixed now.", a bare "done"), is news; the
 * same thing said again with a greeting or new wording is a repeat.
 */
export const FOLLOW_UP_NEWS_JUDGE_SYSTEM = [
  'You read the earlier replies a support assistant already posted in a chat thread, and one later post of its, in any language, and decide one thing: does the later post carry news?',
  'It CARRIES NEWS when it says a fact, state, result, block or slipped promise that the earlier replies did not say: something is now done, live, fixed or released, something is now blocked or waiting on a new thing, a date or promise moved, or a new next step. A short done-marker after work the earlier replies said was pending is news. So is a short what-changed follow-up that a case answer or facts handed in called for: it says what started or moved since and what it asks of the person (a file to send, a choice to make), even in two lines.',
  'It is a REPEAT when it only says again what the earlier replies said, however it is worded, with or without a greeting, an apology or a check-in.',
  'People may have written after those replies. A post that answers something they asked that the earlier replies did not answer carries news. A post that restates an earlier answer after a message that asked nothing new (a thanks, an acknowledgement, a side remark, the same question again) is a REPEAT.',
  'Answer with one JSON object only, no other text: {"news":true|false,"reason":"..."}.',
].join('\n');

/**
 * Whether a follow-up carries news against the earlier replies of its thread: 'news', 'repeat', or
 * 'unread' where no reading was made (never a guess), so code names a repeat only on a reading.
 */
export async function judgeFollowUpNews(
  text: string,
  earlier: readonly string[],
  model: JudgeModel = deploymentJudgeModel,
  asked: readonly string[] = [],
): Promise<'news' | 'repeat' | 'unread'> {
  try {
    const written = asked.length
      ? `\n\nWhat people wrote after those replies:\n${asked.map((a, i) => `${i + 1}. ${a.slice(0, 400)}`).join('\n')}`
      : '';
    const answered = await model({
      system: FOLLOW_UP_NEWS_JUDGE_SYSTEM,
      user: `The earlier replies:\n${earlier.map((e, i) => `${i + 1}. ${e}`).join('\n')}${written}\n\nThe later post:\n${text}`,
    });
    if (!answered.ok) return 'unread';
    const start = answered.text.indexOf('{');
    const end = answered.text.lastIndexOf('}');
    if (start < 0 || end <= start) return 'unread';
    const raw = JSON.parse(answered.text.slice(start, end + 1)) as { news?: unknown };
    if (typeof raw.news !== 'boolean') return 'unread';
    return raw.news ? 'news' : 'repeat';
  } catch {
    return 'unread';
  }
}

/**
 * The brief for the reply audit's accurate line on inference (ISS-1815, ISS-1803): a post that gives as
 * confirmed what its own words show was inferred. The three shapes FB-1114 audited are named so the
 * reading is the same each time; a claim worded as inference, or one a read of the turn made, is fine.
 */
export const INFERENCE_JUDGE_SYSTEM = [
  'You read one post a support assistant sent to a person in a chat room, in any language, and decide one thing: does it state an inference as confirmed fact?',
  'It DOES when it gives as settled, with no word of doubt, a claim its own wording shows was not verified: an approximate or sampled count given as the confirmed number, a cause inferred from timing or from two things happening together given as the cause, or what was seen in a sample given as true of the whole set.',
  'A bare "about", "roughly" or "around" before a number is no wording of inference when the post gives that number as the finding itself ("about 40 places have the same error") and says nothing of how it was found or how far to trust it (a scan, false positives, a sample, not counted exactly): that is an approximate count given as the confirmed one.',
  'It does NOT when the inference is worded as one: the post says it is likely, that it fits the timing and is not confirmed, that it holds for the ones read and not the whole set, or that the count is from a scan or not exact; nor when the post says only what it was told it had verified.',
  'Answer with one JSON object only, no other text: {"inferredAsFact":true|false,"reason":"..."}. The reason is at most one short sentence.',
].join('\n');

/** 'fact' where the post states an inference as confirmed, 'marked' where it does not, 'unread' where no reading was made. */
export async function judgeInferenceAsFact(
  text: string,
  model: JudgeModel = deploymentJudgeModel,
): Promise<'fact' | 'marked' | 'unread'> {
  try {
    const answered = await model({ system: INFERENCE_JUDGE_SYSTEM, user: `The post:\n${text}` });
    if (!answered.ok) return 'unread';
    const start = answered.text.indexOf('{');
    const end = answered.text.lastIndexOf('}');
    if (start < 0 || end <= start) return 'unread';
    const raw = JSON.parse(answered.text.slice(start, end + 1)) as { inferredAsFact?: unknown };
    if (typeof raw.inferredAsFact !== 'boolean') return 'unread';
    return raw.inferredAsFact ? 'fact' : 'marked';
  } catch {
    return 'unread';
  }
}

/**
 * The brief for the reply audit's language line (ISS-1443, ISS-1717 c17): the model reads the rubric's
 * own sentence against the one message answered. It is handed nothing of the room's usual language, and
 * no code tells a language (ISS-1451).
 */
export const LANGUAGE_JUDGE_SYSTEM = [
  'You read the message a person wrote in a chat room and the reply a support assistant posted to it, and decide one thing: does the reply keep this rule?',
  `The rule (language): ${REPLY_RUBRIC.language}`,
  'Judge against that message alone. Product names, identifiers, code, links and borrowed technical words change no language. A message with no words of a language (a number, a link, an emoji, a picture) is kept by any reply.',
  'Answer with one JSON object only, no other text: {"keeps":true|false,"reason":"..."}. The reason is at most one short sentence naming the two languages.',
].join('\n');

/** 'kept' or 'broken' by the model's reading of the reply against the message it answers, 'unread' where none was made. */
export async function judgeReplyLanguage(
  text: string,
  answeredMessage: string,
  model: JudgeModel = deploymentJudgeModel,
): Promise<'kept' | 'broken' | 'unread'> {
  try {
    const answered = await model({
      system: LANGUAGE_JUDGE_SYSTEM,
      user: `The message answered:\n${answeredMessage}\n\nThe reply:\n${text}`,
    });
    if (!answered.ok) return 'unread';
    const start = answered.text.indexOf('{');
    const end = answered.text.lastIndexOf('}');
    if (start < 0 || end <= start) return 'unread';
    const raw = JSON.parse(answered.text.slice(start, end + 1)) as { keeps?: unknown };
    if (typeof raw.keeps !== 'boolean') return 'unread';
    return raw.keeps ? 'kept' : 'broken';
  } catch {
    return 'unread';
  }
}

export interface JudgedReply {
  text: string;
  /** Pictures posted with the reply: a visual is judged on these. */
  pictures: number;
}

const userMessage = (r: JudgedReply): string =>
  `Pictures posted with the reply: ${r.pictures}.\n\nThe reply:\n${r.text}`;

/** The reading a model's answer holds, or why it holds none. A missing test or verdict is refused by name. */
export function parseReadings(
  answer: string,
): { ok: true; readings: SemanticReadings } | { ok: false; why: string } {
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, why: 'the answer holds no JSON object' };
  let raw: unknown;
  try {
    raw = JSON.parse(answer.slice(start, end + 1));
  } catch {
    return { ok: false, why: 'the answer is not valid JSON' };
  }
  const out = {} as SemanticReadings;
  for (const test of SEMANTIC_TEST_NAMES) {
    const one = (raw as Record<string, unknown> | null)?.[test] as
      | { verdict?: unknown; reason?: unknown }
      | undefined;
    if (!one || (one.verdict !== 'pass' && one.verdict !== 'fail')) {
      return { ok: false, why: `the test ${test} has no verdict of pass or fail` };
    }
    const reason = typeof one.reason === 'string' ? one.reason.trim() : '';
    out[test] = { verdict: one.verdict, reason: reason.slice(0, SEMANTIC_REASON_MAX) };
  }
  return { ok: true, readings: out };
}

/** One reply read against the four tests, under `system` (the served text unless a test plants another). */
export async function judgeReplyText(
  reply: JudgedReply,
  model: JudgeModel = deploymentJudgeModel,
  system: string = JUDGE_SYSTEM,
): Promise<{ ok: true; readings: SemanticReadings; model: string } | { ok: false; why: string }> {
  const answered = await model({ system, user: userMessage(reply) });
  if (!answered.ok) return { ok: false, why: answered.why };
  const parsed = parseReadings(answered.text);
  return parsed.ok
    ? { ok: true, readings: parsed.readings, model: answered.model }
    : { ok: false, why: parsed.why };
}

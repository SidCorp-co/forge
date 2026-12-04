// The semantic judge of a room's replies (ISS-1534, ISS-1540; owner ruling 2026-12-04, REQ-117). The
// computational rules (`reply-metrics.ts:barBreaches`) read counts and no words; these four tests need a
// reading, so a model reads each reply (through the deployment's own chat port, `integrations/llm`, the
// path the release replay uses: no new library) and answers a verdict and a short reason per test:
// answer-first, only what the person needs, a visual when explaining a process or a screen, plain
// language. A reading that cannot be parsed is an error named, never a guessed pass. What the judge
// finds is observed and warned until the owner accepts a calibration (`semantic-judge-store.ts`); it
// never refuses or rewrites a reply.

import {
  SEMANTIC_REASON_MAX,
  SEMANTIC_TEST_NAMES,
  SEMANTIC_TESTS,
  type SemanticReadings,
} from '@forge/contracts/support-judge';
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
  `Answer with one JSON object only, no other text: {"answer_first":{"verdict":"pass"|"fail","reason":"..."},"only_what_needed":{...},"visual_when_explaining":{...},"plain_language":{...}}. A reason is at most ${SEMANTIC_REASON_MAX} characters and quotes nothing the reply says word for word.`,
].join('\n');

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

/** One reply read against the four tests. */
export async function judgeReplyText(
  reply: JudgedReply,
  model: JudgeModel = deploymentJudgeModel,
): Promise<{ ok: true; readings: SemanticReadings; model: string } | { ok: false; why: string }> {
  const answered = await model({ system: JUDGE_SYSTEM, user: userMessage(reply) });
  if (!answered.ok) return { ok: false, why: answered.why };
  const parsed = parseReadings(answered.text);
  return parsed.ok
    ? { ok: true, readings: parsed.readings, model: answered.model }
    : { ok: false, why: parsed.why };
}

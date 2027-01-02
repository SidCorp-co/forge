// The steward and core settle every lesson (REQ-50 r2 BC-2, BC-5; docs/proposals/lessons.md): each
// proposal is checked by the fast model against the corrections it came from, the approved lessons and
// the requirements and designs in its scope, then approved, edited and approved, or rejected with a
// reason; each confusion an agent reported is judged on both sides and its recommendation, then the
// lesson is kept, edited or retired with a reason. Every act goes through the lessons module's own
// decisions as the steward account, so the kernel keeps each move and its reason. No person is asked.
// Where the model gives no usable answer, or a decision is refused, the item stays waiting, is named
// in the log, and is tried again on the next pass: nothing is approved by default.

import { REASON_SENTENCE_MAX } from '@forge/contracts/comments';
import {
  LESSON_ABOUTS,
  LESSON_ITEM_KINDS,
  LESSON_LIMITS,
  LESSON_RESOLUTIONS,
  type LessonScope,
  lessonKey,
} from '@forge/contracts/lessons';
import { z } from 'zod';
import { callFastModelObject } from '../integrations/llm/index.js';
import {
  approveLesson,
  decideConfusion,
  deferConfusion,
  deferLesson,
  type GatherLesson,
  gatherInput,
  type LessonActor,
  type LessonEdit,
  lessonsPorts,
  type OpenConfusion,
  openConfusions,
  type ProposedLesson,
  proposedLessons,
  rejectLesson,
} from '../lessons/index.js';
import { logger } from '../lib/logger.js';
import { isRefusal, type RefusalError } from '../lib/refusal.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { cardChoices, takenAnchor } from './lessons-anchor.js';
import { adopts, CARD_CHOICES, type Replayer } from './lessons-lifecycle.js';
import { noteJudgeMiss } from './lessons-pass-report.js';
import { lessonScopeText } from './lessons-scope.js';

const JUDGE_MAX_TOKENS = 800;
const sentence = z.string().min(1).max(LESSON_LIMITS.sentenceChars);
const reason = z.string().min(1).max(REASON_SENTENCE_MAX);

const reviewSchema = z.object({
  verdict: z.enum(['approve', 'edit', 'reject']),
  sentence: sentence.nullable(),
  scope: z.enum(['project', 'area', 'item_kind']).nullable(),
  areaId: z.string().nullable(),
  itemKind: z.enum(LESSON_ITEM_KINDS).nullable(),
  about: z.enum(LESSON_ABOUTS).nullish(),
  reason,
});
export type LessonReview = z.infer<typeof reviewSchema>;

const settleSchema = z.object({
  resolution: z.enum(LESSON_RESOLUTIONS),
  sentence: sentence.nullable(),
  /** What the lesson is about, where the confusion shows its anchor names something else (ISS-1251 c4). */
  anchor: z.string().nullish(),
  reason,
});
export type ConfusionVerdict = z.infer<typeof settleSchema>;

export interface ReviewInput {
  lesson: ProposedLesson;
  approved: GatherLesson[];
  scope: string;
}
export interface SettleInput {
  confusion: OpenConfusion;
  scope: string;
  /** The cards nearest the lesson, which a corrected anchor names one of. */
  cards?: readonly { id: string; purpose: string }[];
}

/** How the pass reviews a proposal: the fast model through the gateway, or a test's own answer. */
export type Reviewer = (projectId: string, input: ReviewInput) => Promise<LessonReview | null>;
/** How the pass settles a confusion: the fast model through the gateway, or a test's own answer. */
export type Settler = (projectId: string, input: SettleInput) => Promise<ConfusionVerdict | null>;

const scopeWords = (scope: LessonScope) =>
  scope.kind === 'project'
    ? 'the whole project'
    : scope.kind === 'area'
      ? `the requirement area ${scope.areaId}`
      : `every ${scope.itemKind} an agent produces`;

export function reviewPrompt(input: ReviewInput): string {
  const { lesson } = input;
  return [
    "You are the project's steward. You proposed the lesson below from corrections made to the project's agents; now check it before any agent applies it. No person reviews it after you.",
    '- `approve` when its sentence says what the corrections meant, in one imperative an agent can apply, and contradicts no requirement, design or approved lesson below.',
    "- `edit` when the point is right but the wording or the scope is not: give the new `sentence`, or the narrowest `scope` that fits (`area` with its areaId, `item_kind` with its itemKind), or `about` where the corrections are about the other kind (`app`: the app's own behaviour; `process`: an agent's judgement or a Forge step), or several.",
    '- `reject` when the corrections do not make one point, when it contradicts a requirement, design or approved lesson (name which), or when an approved lesson already says it.',
    'Always give a one-sentence `reason`.',
    `The lesson: ${lessonKey(lesson.number)}, scope ${scopeWords(lesson.scope)}, about ${lesson.about ?? 'nothing said'}${lesson.supersedes ? `, replacing ${lessonKey(lesson.supersedes)}` : ''}: ${lesson.sentence}`,
    `The corrections it came from:\n${markUntrusted(
      lesson.corrections.map((c) => `- ${c.itemKey}: ${c.reason}`).join('\n') || '(none)',
      { source: 'the corrections people said' },
    )}`,
    `Approved lessons:\n${input.approved.map((l) => `- ${lessonKey(l.number)} (${l.scope}): ${l.sentence}`).join('\n') || '(none)'}`,
    input.scope,
  ].join('\n\n');
}

export function settlePrompt(input: SettleInput): string {
  const { confusion: c } = input;
  const against = c.other.lesson
    ? `${c.other.lesson}: ${c.other.sentence ?? ''}`
    : (c.other.ref ?? 'nothing named');
  return [
    "You are the project's steward. An agent stopped applying the lesson below and reported a confusion instead of guessing; the lesson is held, out of every prompt, until you settle it. No person decides it after you.",
    '- `keep` when the lesson stands as written and the other side does not defeat it.',
    '- `edit` when a clearer or narrower sentence settles it: give the new `sentence` (or leave it null to take the recommended one).',
    '- `retire` when the lesson is wrong, contradicts a requirement or design below, or does more harm than good.',
    "Always give a one-sentence `reason`. Where the confusion shows the lesson's anchor names something it is not about, keep or edit it and give the right `anchor` (one of the cards below, a `REQ-<n> BC-<m>` or a code path); else leave `anchor` null.",
    `The lesson: ${lessonKey(c.lesson.number)}, scope ${scopeWords(c.lesson.scope)}, anchor ${c.lesson.anchor ?? 'none'}: ${c.lesson.sentence}`,
    cardChoices(input.cards ?? []),
    `The confusion (${c.kind}), held against ${against}:\n${markUntrusted(
      [
        `- The lesson's side: ${c.sides.lesson}`,
        `- The other side: ${c.sides.other}`,
        `- Recommended: ${c.recommended.resolution}${c.recommended.sentence ? `, reading: ${c.recommended.sentence}` : ''}`,
      ].join('\n'),
      { source: 'the agent that reported it' },
    )}`,
    input.scope,
  ].join('\n\n');
}

export const modelReviewer: Reviewer = async (projectId, input) => {
  const answer = await callFastModelObject(
    { surface: 'lessons', projectId, what: 'a proposed lesson reviewed' },
    reviewPrompt(input),
    reviewSchema,
    { maxTokens: JUDGE_MAX_TOKENS },
  );
  if (answer.ok) return answer.value;
  noteJudgeMiss(answer.miss, answer.detail);
  logger.warn(
    { projectId, lesson: lessonKey(input.lesson.number), miss: answer.miss, detail: answer.detail },
    'steward: a proposed lesson was not reviewed',
  );
  return null;
};

export const modelSettler: Settler = async (projectId, input) => {
  const answer = await callFastModelObject(
    { surface: 'lessons', projectId, what: 'a lesson confusion settled' },
    settlePrompt(input),
    settleSchema,
    { maxTokens: JUDGE_MAX_TOKENS },
  );
  if (answer.ok) return answer.value;
  noteJudgeMiss(answer.miss, answer.detail);
  logger.warn(
    { projectId, confusion: input.confusion.id, miss: answer.miss, detail: answer.detail },
    'steward: a lesson confusion was not settled',
  );
  return null;
};

/** The edit a review asks for, or null where it names none it can carry. */
function editOf(r: LessonReview): LessonEdit | null {
  let scope: LessonScope | undefined;
  if (r.scope === 'project') scope = { kind: 'project' };
  if (r.scope === 'area') {
    if (!r.areaId) return null;
    scope = { kind: 'area', areaId: r.areaId };
  }
  if (r.scope === 'item_kind') {
    if (!r.itemKind) return null;
    scope = { kind: 'item_kind', itemKind: r.itemKind };
  }
  const about = r.about ?? undefined;
  if (!r.sentence && !scope && !about) return null;
  return { sentence: r.sentence ?? undefined, scope, about };
}

export interface SettleTally {
  approved: number;
  rejected: number;
  settled: number;
  /** Items left waiting for the next pass: no usable answer, or a refused decision. */
  waiting: number;
}

/**
 * One item left waiting, named in the log with why, and sent to the back of the next pass's reads
 * (`defer`: a proposal by its lesson, a confusion by itself), so an item that keeps failing never
 * holds its place ahead of the rest.
 */
async function wait(
  tally: SettleTally,
  projectId: string,
  item: string,
  why: string,
  defer: (why: string) => Promise<void>,
): Promise<void> {
  tally.waiting += 1;
  logger.warn({ projectId, item, why }, 'steward: a lesson item waits for the next pass');
  await defer(why);
}

/** A refusal leaves the item waiting; anything else is the pass's failure. */
async function refusedWaits(
  act: () => Promise<unknown>,
  onRefused: (err: RefusalError) => Promise<void>,
): Promise<boolean> {
  try {
    await act();
    return true;
  } catch (err) {
    if (!isRefusal(err)) throw err;
    await onRefused(err);
    return false;
  }
}

async function reviewOne(
  projectId: string,
  actor: LessonActor,
  lesson: ProposedLesson,
  input: { approved: GatherLesson[]; review: Reviewer; replay: Replayer },
  tally: SettleTally,
): Promise<void> {
  const key = lessonKey(lesson.number);
  const scope = await lessonScopeText(projectId, lesson.scope);
  const answer = await input.review(projectId, { lesson, approved: input.approved, scope });
  const back = () => deferLesson(projectId, lesson.number);
  if (!answer) return wait(tally, projectId, key, 'the review gave no answer', back);
  const edit = answer.verdict === 'edit' ? editOf(answer) : undefined;
  if (edit === null) {
    return wait(tally, projectId, key, 'the review asked an edit it did not name', back);
  }
  const refused = (err: RefusalError) =>
    wait(tally, projectId, key, `refused: ${err.message}`, back);
  if (answer.verdict === 'reject') {
    const done = await refusedWaits(
      () => rejectLesson({ projectId, ref: key, actor, reason: answer.reason }),
      refused,
    );
    if (done) tally.rejected += 1;
    return;
  }
  // replay before adopt (ISS-1251 §5): the lesson as it would read is replayed on the failures it came
  // from and the lessons in force; one that fixes none of them, or breaks one, is not adopted
  const replay = {
    change: edit?.sentence ?? lesson.sentence,
    was: null,
    failures: lesson.corrections.map((c) => c.reason),
    goods: input.approved.map((l) => `${lessonKey(l.number)}: ${l.sentence}`),
  };
  const replayed = await input.replay(projectId, replay);
  if (!replayed) return wait(tally, projectId, key, 'the replay gave no answer', back);
  if (!adopts(replayed, replay)) {
    const why = `Replay did not adopt it: fixed ${replayed.fixed} of ${replay.failures.length} failures${replayed.broken.length ? `, broke ${replayed.broken.length} good case(s)` : ''}; ${replayed.reason}`;
    const done = await refusedWaits(
      () => rejectLesson({ projectId, ref: key, actor, reason: why.slice(0, 2000) }),
      refused,
    );
    if (done) tally.rejected += 1;
    return;
  }
  const done = await refusedWaits(
    () => approveLesson({ projectId, ref: key, actor, edit, reason: answer.reason }),
    refused,
  );
  if (done) tally.approved += 1;
}

async function settleOne(
  projectId: string,
  actor: LessonActor,
  confusion: OpenConfusion,
  settle: Settler,
  tally: SettleTally,
): Promise<void> {
  const item = `${lessonKey(confusion.lesson.number)} confusion ${confusion.id}`;
  const scope = await lessonScopeText(projectId, confusion.lesson.scope);
  const cards = await lessonsPorts().cardsLike(confusion.lesson.sentence, CARD_CHOICES);
  const answer = await settle(projectId, { confusion, scope, cards });
  const back = (why: string) =>
    deferConfusion(
      projectId,
      confusion.id,
      `the steward's settlement of its ${confusion.kind} confusion, tried again on the next lessons pass: ${why}`,
    );
  if (!answer) return wait(tally, projectId, item, 'the settlement gave no answer', back);
  // a card anchor is taken where the settlement was offered it or the raiser named it (ISS-1251 c4)
  const anchor = answer.anchor
    ? takenAnchor(answer.anchor, cards, `${confusion.sides.lesson} ${confusion.sides.other}`)
    : null;
  if (answer.anchor && !anchor) {
    return wait(
      tally,
      projectId,
      item,
      `a right anchor: the settlement named ${answer.anchor}, no card it was offered or the raiser named; a confusion naming the card, REQ-n BC-m or file.ts:symbol the lesson is about moves it there`,
      back,
    );
  }
  const done = await refusedWaits(
    () =>
      decideConfusion({
        projectId,
        confusionId: confusion.id,
        actor,
        settle: {
          resolution: answer.resolution,
          sentence: answer.sentence ?? undefined,
          anchor: anchor ?? undefined,
          reason: answer.reason,
        },
      }),
    async (err) => {
      // a confusion settled with its lesson, retired on another confusion this pass, waits for nothing
      if (err.refusals.some((r) => r.code === 'LESSON_CONFUSION_DECIDED')) return;
      await wait(tally, projectId, item, `refused: ${err.message}`, back);
    },
  );
  if (done) tally.settled += 1;
}

/** Settle what waits in one project: every proposal reviewed, then every open confusion. */
export async function settleLessons(
  projectId: string,
  stewardId: string,
  judges: { review: Reviewer; settle: Settler; replay: Replayer },
  tally: SettleTally,
): Promise<void> {
  const actor: LessonActor = { userId: stewardId, agency: 'agent' };
  const proposed = await proposedLessons(projectId);
  if (proposed.length > 0) {
    const approved = (await gatherInput(projectId)).lessons.filter((l) => l.status === 'approved');
    for (const lesson of proposed) {
      await reviewOne(
        projectId,
        actor,
        lesson,
        { approved, review: judges.review, replay: judges.replay },
        tally,
      );
    }
  }
  for (const confusion of await openConfusions(projectId)) {
    await settleOne(projectId, actor, confusion, judges.settle, tally);
  }
}

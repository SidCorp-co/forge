// The shape REQ-112 asks of a room post (guide `room-reply`): read by draft_check, counted over a replay set; refuses nothing.

import { RECOMMENDS } from './reply-audit/hard-shape.js';
import { median } from './reply-burst.js';
import { decisionsIn } from './reply-patterns.js';

export const REPLY_MAX_LINES = 5;

export const OPTION_WORDS_MAX = 14;

const OPTION_LINE = /^\s*(?:[-*•]|\(?(?:[1-9]|[a-d])[.)])\s+\S/iu;
const TABLE_LINE = /^\s*\|.*\|\s*$/u;

const linesOf = (text: string): string[] => text.split('\n').filter((l) => l.trim().length > 0);

export const lineCountIn = (text: string): number => linesOf(text).length;

export const optionLinesIn = (text: string): string[] =>
  linesOf(text).filter((l) => OPTION_LINE.test(l));

const wordsIn = (line: string): number => line.trim().split(/\s+/u).length;

export function lengthProblemIn(text: string, maxLines: number = REPLY_MAX_LINES): string | null {
  const n = lineCountIn(text);
  return n > maxLines
    ? `it runs ${n} lines, the bar is ${maxLines}: the outcome first, the rest in a picture or a page you link`
    : null;
}

export function replyShapeIn(text: string, maxLines: number = REPLY_MAX_LINES): string[] {
  const found: string[] = [];
  const lines = linesOf(text);
  const tooLong = lengthProblemIn(text, maxLines);
  if (tooLong) found.push(tooLong);
  if (lines.filter((l) => TABLE_LINE.test(l)).length >= 2) {
    found.push('it writes a table as text: render it as an image (support.render) and attach it');
  }
  const options = optionLinesIn(text);
  const asks = options.length >= 2 || decisionsIn(text) > 0;
  if (asks && !RECOMMENDS.test(text)) {
    found.push(
      options.length >= 2
        ? 'it puts an option block with no line recommending one and why'
        : 'it asks with no line recommending an answer and why',
    );
  }
  const long = options.filter((l) => wordsIn(l) > OPTION_WORDS_MAX);
  if (long.length > 0) {
    found.push(
      `${long.length} option line(s) run over ${OPTION_WORDS_MAX} words: an option and its cost in a few words`,
    );
  }
  const firstOption = lines.findIndex((l) => OPTION_LINE.test(l));
  if (options.length >= 2 && firstOption > 1) {
    found.push('it puts background above the question: the block opens on the question itself');
  }
  return found;
}

export type ReplayVisual = 'marked_screenshot' | 'diagram' | 'table';

export interface ReplayReply {
  id: string;
  text: string;
  about: 'screen' | 'flow' | 'choice' | 'plain';
  images: readonly ReplayVisual[];
}

export interface ReplayMeasure {
  replies: number;
  medianLines: number;
  overLimit: number;
  questions: number;
  questionsInShape: number;
  screens: { total: number; marked: number };
  flowsAndChoices: { total: number; pictured: number };
  broken: { id: string; problems: string[] }[];
}

const isQuestion = (text: string): boolean =>
  optionLinesIn(text).length >= 2 || decisionsIn(text) > 0;

export function measureReplay(replies: readonly ReplayReply[]): ReplayMeasure {
  const broken = replies
    .map((r) => ({ id: r.id, problems: replyShapeIn(r.text) }))
    .filter((r) => r.problems.length > 0);
  const asks = replies.filter((r) => isQuestion(r.text));
  const screens = replies.filter((r) => r.about === 'screen');
  const shaped = replies.filter((r) => r.about === 'flow' || r.about === 'choice');
  return {
    replies: replies.length,
    medianLines: median(replies.map((r) => lineCountIn(r.text))),
    overLimit: replies.filter((r) => lineCountIn(r.text) > REPLY_MAX_LINES).length,
    questions: asks.length,
    questionsInShape: asks.filter((r) => replyShapeIn(r.text).length === 0).length,
    screens: {
      total: screens.length,
      marked: screens.filter((r) => r.images.includes('marked_screenshot')).length,
    },
    flowsAndChoices: {
      total: shaped.length,
      pictured: shaped.filter((r) => r.images.some((i) => i === 'diagram' || i === 'table')).length,
    },
    broken: broken.map((b) => ({ id: b.id, problems: b.problems })),
  };
}

export function formatMeasure(m: ReplayMeasure): string {
  return [
    `replies ${m.replies}: median ${m.medianLines} lines, ${m.overLimit} over ${REPLY_MAX_LINES}`,
    `questions ${m.questionsInShape}/${m.questions} in the block shape`,
    `screens with a marked screenshot ${m.screens.marked}/${m.screens.total}; flows and choices with a diagram or table ${m.flowsAndChoices.pictured}/${m.flowsAndChoices.total}`,
    ...m.broken.map((b) => `${b.id}: ${b.problems.join('; ')}`),
  ].join('\n');
}

// The shape REQ-112 asks of a room post (guide `room-reply`): read by draft_check, counted over a replay set; refuses nothing.

import { BLOCK_OPTION_LINE, isAskBlock, RECOMMENDS } from './reply-audit/hard-shape.js';
import { median } from './reply-burst.js';
import { decisionsIn } from './reply-patterns.js';

export const REPLY_MAX_LINES = 5;

export const OPTION_WORDS_MAX = 14;

const OPTION_LINE = BLOCK_OPTION_LINE;
const CHOICE_WORDS =
  /(?<![\p{L}\p{N}_])(?:either|or|alternatively|two (?:ways|options)|one way|another way|hoặc|hay là|hay|một là|cách một|cách hai)(?![\p{L}\p{N}_])/iu; // i18n-allow: the Vietnamese words of a choice
const SENTENCE = /[^.?!\n]+[.?!]?/gu;

// An ask is known by what it requests of the person waiting, not by a '?' alone (ISS-2045 c1-c3): an
// imperative to decide, a request for their word, or a question word opening a sentence. A statement that
// merely holds 'hoặc' or 'either' matches none of these. // i18n-allow: Vietnamese word quoted
const ASK_REQUEST = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${[
    'anh\\s+(?:chọn|duyệt|quyết|cho\\s+phép|xác\\s+nhận)', // i18n-allow: Vietnamese ask words
    'chọn\\s+(?:một|giúp|cho)', // i18n-allow: Vietnamese ask words
    'duyệt\\s+hay', // i18n-allow: Vietnamese ask words
    'có\\s+cho\\s+phép', // i18n-allow: Vietnamese ask words
    'em\\s+đề\\s+xuất', // i18n-allow: Vietnamese ask words
    'cho\\s+em\\s+biết', // i18n-allow: Vietnamese ask words
    'vui\\s+lòng\\s+(?:chọn|duyệt|cho\\s+biết)', // i18n-allow: Vietnamese ask words
    'do\\s+you\\s+want',
    'would\\s+you\\s+like',
    'should\\s+(?:we|i)',
    'please\\s+(?:choose|decide|confirm|approve)',
    'i\\s+need\\s+to\\s+know',
    'let\\s+me\\s+know',
    'tell\\s+me',
  ].join('|')})(?![\\p{L}\\p{N}_])`,
  'iu',
); // i18n-allow: the Vietnamese words of a request to decide

export const asksInSentence = (sentence: string): boolean =>
  /\?\s*$/u.test(sentence.trim()) ||
  /^\s*(?:which|anh\s+muốn)(?![\p{L}\p{N}_])/iu.test(sentence) || // i18n-allow: Vietnamese ask word
  ASK_REQUEST.test(sentence);

const askSentencesIn = (text: string): string[] =>
  (text.match(SENTENCE) ?? []).filter(asksInSentence);

export const choiceInProse = (text: string): boolean =>
  optionLinesIn(text).length < 2 && askSentencesIn(text).some((q) => CHOICE_WORDS.test(q));
const TABLE_LINE = /^\s*\|.*\|\s*$/u;

const linesOf = (text: string): string[] => text.split('\n').filter((l) => l.trim().length > 0);

export const lineCountIn = (text: string): number => linesOf(text).length;

export const optionLinesIn = (text: string): string[] =>
  linesOf(text).filter((l) => OPTION_LINE.test(l));

export const asksIn = (text: string): boolean =>
  linesOf(text).some(
    (l) => !OPTION_LINE.test(l) && (decisionsIn(l) > 0 || askSentencesIn(l).length > 0),
  ) ||
  (optionLinesIn(text).length >= 2 && RECOMMENDS.test(text));

const wordsIn = (line: string): number => line.trim().split(/\s+/u).length;

export function lengthProblemIn(text: string, maxLines: number = REPLY_MAX_LINES): string | null {
  const n = lineCountIn(text);
  return n > maxLines && !isAskBlock(text)
    ? `it runs ${n} lines, the bar is ${maxLines}: the outcome first, the rest in a picture or a page you link`
    : null;
}

export type ShapeRule =
  | 'ROOM_REPLY_LENGTH'
  | 'ROOM_REPLY_TABLE_AS_TEXT'
  | 'ROOM_REPLY_NO_RECOMMENDATION'
  | 'ROOM_REPLY_OPTION_LONG'
  | 'ROOM_REPLY_BACKGROUND_FIRST'
  | 'ROOM_REPLY_CHOICE_IN_PROSE'
  | 'ROOM_ASK_OPTIONS';

export interface ShapeFinding {
  rule: ShapeRule;
  problem: string;
}

export function shapeFindingsIn(text: string, maxLines: number = REPLY_MAX_LINES): ShapeFinding[] {
  const found: ShapeFinding[] = [];
  const lines = linesOf(text);
  const tooLong = lengthProblemIn(text, maxLines);
  if (tooLong) found.push({ rule: 'ROOM_REPLY_LENGTH', problem: tooLong });
  if (lines.filter((l) => TABLE_LINE.test(l)).length >= 2) {
    found.push({
      rule: 'ROOM_REPLY_TABLE_AS_TEXT',
      problem: 'it writes a table as text: render it as an image (support.render) and attach it',
    });
  }
  const asked = asksIn(text);
  const options = asked ? optionLinesIn(text) : [];
  const prose = choiceInProse(text);
  const asks = asked || prose;
  if (prose) {
    found.push({
      rule: 'ROOM_REPLY_CHOICE_IN_PROSE',
      problem:
        'it puts a choice inside a paragraph: ask it as one block (the question, an option per line, one line recommending one and why)',
    });
  }
  if (asks && !RECOMMENDS.test(text)) {
    found.push({
      rule: 'ROOM_REPLY_NO_RECOMMENDATION',
      problem:
        options.length >= 2
          ? 'it puts an option block with no line recommending one and why'
          : 'it asks with no option block and no line recommending an answer and why: one block, the question, an option per line, one line recommending one',
    });
  }
  const long = options.filter((l) => wordsIn(l) > OPTION_WORDS_MAX);
  if (long.length > 0) {
    found.push({
      rule: 'ROOM_REPLY_OPTION_LONG',
      problem: `${long.length} option line(s) run over ${OPTION_WORDS_MAX} words: an option and its cost in a few words`,
    });
  }
  const firstOption = lines.findIndex((l) => OPTION_LINE.test(l));
  if (options.length >= 2 && firstOption > 1) {
    found.push({
      rule: 'ROOM_REPLY_BACKGROUND_FIRST',
      problem: 'it puts background above the question: the block opens on the question itself',
    });
  }
  return found;
}

export function replyShapeIn(text: string, maxLines: number = REPLY_MAX_LINES): string[] {
  return shapeFindingsIn(text, maxLines).map((f) => f.problem);
}

export function askShapeIn(text: string): ShapeFinding[] {
  const found = shapeFindingsIn(text);
  if (optionLinesIn(text).length < 2) {
    found.unshift({
      rule: 'ROOM_ASK_OPTIONS',
      problem: 'a question is one block with an option per line (1) … 2) …), at least two options',
    });
  }
  return found;
}

export const READ_GUIDE =
  'The guide room-reply holds the shape (outcome first, at most 5 lines, a question as one block); read a draft first with POST /api/projects/:id/support/master-draft-checks { draft }.';

export function postShapeNote(
  text: string,
  found: readonly ShapeFinding[] = shapeFindingsIn(text),
): string | undefined {
  if (found.length === 0) return undefined;
  return `This post is off the room-reply shape (${found.map((f) => f.rule).join(', ')}): ${found.map((f) => f.problem).join('; ')}. It stands; where it only needs a fix, edit it. ${READ_GUIDE}`;
}

export const ASK_BLOCK = [
  'What you need decided, in one line?',
  '1) First option - its cost in a few words',
  '2) Second option - its cost in a few words',
  'I recommend 1: the reason, in one line.',
].join('\n');

export interface ShapeDay {
  day: string;
  posts: number;
  met: number;
  share: number;
  broke: Partial<Record<ShapeRule, number>>;
}

export function shapeDays(posts: readonly { at: Date; text: string }[]): ShapeDay[] {
  const days = new Map<string, ShapeDay>();
  for (const p of posts) {
    const day = p.at.toISOString().slice(0, 10);
    const d = days.get(day) ?? { day, posts: 0, met: 0, share: 0, broke: {} };
    const found = shapeFindingsIn(p.text);
    d.posts += 1;
    if (found.length === 0) d.met += 1;
    for (const f of found) d.broke[f.rule] = (d.broke[f.rule] ?? 0) + 1;
    days.set(day, d);
  }
  return [...days.values()]
    .map((d) => ({ ...d, share: Math.round((d.met / d.posts) * 100) / 100 }))
    .sort((x, y) => x.day.localeCompare(y.day));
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

export const isQuestion = (text: string): boolean => decisionsIn(text) > 0 || asksIn(text);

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

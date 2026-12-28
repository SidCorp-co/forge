// The shape REQ-112 asks of a room post (guide `room-reply`): read by draft_check, counted over a replay set; refuses nothing.

import type { SUPPORT_DRAFT_PICTURES } from '@forge/contracts/support-reply-audit';
import { REPLY_MAX_LINES, ROOM_REPLY_SHAPE } from '../guides/index.js';
import {
  BLOCK_OPTION_LINE,
  isAskBlock,
  OPERATIONS_REPLY_MAX_LINES,
  RECOMMENDS,
  REPLY_SHAPE_LINE,
} from './reply-audit/hard-shape.js';
import { median } from './reply-burst.js';
import { decisionsIn } from './reply-patterns.js';

export { REPLY_MAX_LINES, ROOM_REPLY_SHAPE };

export const OPTION_WORDS_MAX = 14;

export const roomReplyMaxLines = (kind: string): number =>
  kind === 'operations' ? OPERATIONS_REPLY_MAX_LINES : REPLY_MAX_LINES;

const OPTION_LINE = BLOCK_OPTION_LINE;
const CHOICE_WORDS =
  /(?<![\p{L}\p{N}_])(?:either|or|alternatively|two (?:ways|options)|one way|another way|hoặc|hay là|hay|một là|cách một|cách hai)(?![\p{L}\p{N}_])/iu; // i18n-allow: the Vietnamese words of a choice
const SENTENCE = /[^.?!\n]+[.?!]?/gu;

const VI_ASK_WORDS =
  'anh\\s+(?:chọn|duyệt|quyết|cho\\s+phép|xác\\s+nhận)|chọn\\s+(?:một|giúp|cho)|duyệt\\s+hay|có\\s+cho\\s+phép|em\\s+đề\\s+xuất|cho\\s+em\\s+biết|vui\\s+lòng\\s+(?:chọn|duyệt|cho\\s+biết)'; // i18n-allow: Vietnamese ask words
const ASK_REQUEST = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${[
    VI_ASK_WORDS,
    'do\\s+you\\s+want',
    'would\\s+you\\s+like',
    'should\\s+(?:we|i)',
    'please\\s+(?:choose|decide|confirm|approve)',
    'i\\s+need\\s+to\\s+know',
    'let\\s+me\\s+know',
    'tell\\s+me',
  ].join('|')})(?![\\p{L}\\p{N}_])`,
  'iu',
);

export const asksInSentence = (sentence: string): boolean =>
  /\?\s*$/u.test(sentence.trim()) ||
  /^\s*(?:which|anh\s+muốn)(?![\p{L}\p{N}_])/iu.test(sentence) || // i18n-allow: Vietnamese ask word
  ASK_REQUEST.test(sentence);

const askSentencesIn = (text: string): string[] =>
  (text.match(SENTENCE) ?? []).filter(asksInSentence);

const LINK = /\bhttps?:\/\/[^\s)\]>]+?(?=[.,;!?]*(?:[\s)\]>]|$))/giu;
const wordsOnly = (text: string): string => text.replace(LINK, 'link');

export const choiceInProse = (text: string): boolean =>
  optionLinesIn(text).length < 2 &&
  askSentencesIn(wordsOnly(text)).some((q) => CHOICE_WORDS.test(q));
const TABLE_LINE = /^\s*\|.*\|\s*$/u;

const linesOf = (text: string): string[] => text.split('\n').filter((l) => l.trim().length > 0);

export const lineCountIn = (text: string): number => linesOf(text).length;

const BULLET_LINE = /^\s*[-*•]\s+\S/u;

const lineAsks = (line: string): boolean => {
  const said = wordsOnly(line);
  return !OPTION_LINE.test(line) && (decisionsIn(said) > 0 || askSentencesIn(said).length > 0);
};

export function optionLinesIn(text: string): string[] {
  let asked = false;
  return linesOf(text).filter((l) => {
    if (lineAsks(l)) asked = true;
    return OPTION_LINE.test(l) && (asked || !BULLET_LINE.test(l));
  });
}

export const asksIn = (text: string): boolean =>
  linesOf(text).some(lineAsks) || (optionLinesIn(text).length >= 2 && RECOMMENDS.test(text));

const wordsIn = (line: string): number => line.trim().split(/\s+/u).length;

export function lengthProblemIn(text: string, maxLines: number = REPLY_MAX_LINES): string | null {
  const n = lineCountIn(text);
  return n > maxLines && !(isAskBlock(text) && asksIn(text))
    ? `it runs ${n} lines, the bar is ${maxLines}: the outcome first, the rest in a picture or a page you link`
    : null;
}

export type ShapeRule =
  | 'ROOM_REPLY_LENGTH'
  | 'ROOM_REPLY_TABLE_AS_TEXT'
  | 'ROOM_REPLY_NO_RECOMMENDATION'
  | 'ROOM_REPLY_OPTION_LONG'
  | 'ROOM_REPLY_BACKGROUND_FIRST'
  | 'ROOM_REPLY_OUTCOME_NOT_FIRST'
  | 'ROOM_REPLY_NO_REASON'
  | 'ROOM_REPLY_OPTION_NO_COST'
  | 'ROOM_REPLY_NO_ANSWER_SHAPE'
  | 'ROOM_REPLY_CHOICE_IN_PROSE'
  | 'ROOM_REPLY_SCREEN_NO_PICTURE'
  | 'ROOM_REPLY_FLOW_NO_PICTURE'
  | 'ROOM_REPLY_CHOICE_NO_PICTURE'
  | 'ROOM_ASK_OPTIONS';

export interface ShapeFinding {
  rule: ShapeRule;
  problem: string;
}

// biome-ignore format: the Vietnamese words stay on the one line the language directive covers
const VI = { address: 'anh|chị|em|bạn|ạ|mọi người|cả nhà|nhé|nha', greet: 'xin|chào|dạ|vâng|cảm|ơn|ơi|kính|gửi', courtesy: 'xin\\s+chào|chào|kính\\s+gửi|cảm\\s+ơn|cám\\s+ơn|xin\\s+lỗi|chúc|xin\\s+phép', outcome: 'xong|lên|sửa|chạy|lỗi|hỏng|hoàn\\s+thành|phát\\s+hành|khắc\\s+phục', narrate: '(?:em|mình|tôi)\\s+(?:đã\\s+|vừa\\s+)?(?:kiểm\\s+tra|xem|rà|đọc|tìm\\s+hiểu)|về\\s+(?:việc|vấn\\s+đề|câu\\s+hỏi)|theo\\s+yêu\\s+cầu|bối\\s+cảnh', reason: 'vì|để|bởi|do', announce: '(?:(?:mình|tôi|bên\\s+em)\\s+)?(?:cập\\s+nhật|báo\\s+lại|gửi(?:\\s+\\S+){0,3}?\\s+(?:thông\\s+tin|cập\\s+nhật|tình\\s+hình|báo\\s+cáo))' }; // i18n-allow: the Vietnamese words of an address, a greeting, a courtesy, an outcome, a preamble, a reason and an announcement
const GREETING_WORDS = new Set(
  `hi|hello|hey|thanks|thank|you|dear|good|morning|afternoon|evening|all|team|there|everyone|guys|folks|ok|okay|${VI.greet}|${VI.address}`.split(
    /[|\s]+/u,
  ),
);
const COURTESY_LEAD = new RegExp(
  `^(?:(?:${[...GREETING_WORDS].join('|')})\\s+)*(?:hi|hello|hey|dear|good\\s+(?:morning|afternoon|evening|day|night)|(?:many\\s+)?thanks|thank\\s+you|sorry|apologies|hope|happy|have\\s+a|${VI.courtesy})(?![\\p{L}\\p{N}_])`,
  'iu',
);
const OUTCOME_WORD = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:fixed|done|live|deployed|merged|shipped|released|ready|resolved|works|working|failed|broken|finished|landed|sent|saved|synced|restored|${VI.outcome})(?![\\p{L}\\p{N}_])`,
  'iu',
);
const PICTOGRAPH =
  /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200D|\uFE0F|:[a-z][a-z0-9_+-]*:/gu;
const CLAUSE_BREAK = /[,.!?;:…—–]+|\s-\s/u;
const NAMED = /^\p{Lu}\p{Ll}*$/u;

const UPDATE_NOUN = '(?:status\\s+)?(?:update|news|recap|summary|rundown|report|heads[-\\s]up)s?';
const ANNOUNCE_LEAD = new RegExp(
  `^(?:(?:${[...GREETING_WORDS].join('|')})\\s+)*(?:${[
    `(?:just\\s+)?(?:a\\s+)?(?:quick|short|brief|small|little|daily|weekly|today['’]s)\\s+${UPDATE_NOUN}`,
    `(?:status\\s+)?(?:update|heads[-\\s]up|recap)s?(?:\\s+(?:for|on|from)(?![\\p{L}\\p{N}_])|$)`,
    `here(?:['’]s|\\s+is|\\s+are)\\s+(?:\\S+\\s+){0,2}?(?:${UPDATE_NOUN}|latest|where)`,
    'let\\s+me\\s+(?:give|share|update|bring|fill|catch|send|tell)',
    "(?:(?:i|we)(?:['’]d|\\s+would)?\\s+)?(?:just\\s+)?(?:wanted|want|like)\\s+to\\s+(?:let|update|give|share|check|report|send|tell|bring|fill|catch|loop)",
    '(?:just\\s+)?check(?:ing)?\\s+in',
    VI.announce,
  ].join('|')})(?![\\p{L}\\p{N}_])`,
  'iu',
);

// a clause of address, greeting or filler words alone, or one opening on a courtesy or an announcement that names no outcome
function courtesyOnly(clause: string): boolean {
  const words = clause.trim().split(/\s+/u).filter(Boolean);
  const lower = words.map((w) => w.toLocaleLowerCase('vi'));
  const polite = (w: string, i: number) =>
    GREETING_WORDS.has(lower[i] as string) || w.startsWith('@') || (i > 0 && NAMED.test(w));
  const said = lower.join(' ');
  return (
    words.every(polite) ||
    ((COURTESY_LEAD.test(said) || ANNOUNCE_LEAD.test(said)) && !OUTCOME_WORD.test(clause))
  );
}

const greetingOnly = (line: string): boolean =>
  line.replace(PICTOGRAPH, ' ').split(CLAUSE_BREAK).every(courtesyOnly);

const PREAMBLE = new RegExp(
  `^(?:(?:i|we)(?:\\s+have|['’]ve)?\\s+(?:just\\s+)?(?:checked|looked|read|reviewed|investigated|went\\s+through)|regarding|about\\s+your|as\\s+you\\s+asked|following\\s+up|(?:to\\s+give\\s+(?:you\\s+)?|some\\s+|for\\s+)(?:context|background)|${VI.narrate})(?![\\p{L}\\p{N}_])`,
  'iu',
);

function outcomeNotFirst(lines: readonly string[]): boolean {
  const first = lines[0]?.trim() ?? '';
  if (greetingOnly(first)) return lines.length > 1;
  return PREAMBLE.test(first) && !first.includes(':');
}

const REASONED = new RegExp(
  `[:—–]|\\s-\\s|,\\s*\\S|(?<![\\p{L}\\p{N}_])(?:because|since|as|so|${VI.reason})(?![\\p{L}\\p{N}_])`,
  'iu',
);
const COSTED = /\s[-:]\s|[—–]|:\s|,\s|\s\(/u;
const OPTION_ID = /^\s*\(?([1-9]|[a-d])[.)]/iu;
const LETTERED = /^\s*\(?[a-d][.)]\s/iu;
const NUMBERED_QUESTION = /^\s*\(?[1-9][.)]\s.*\?\s*$/u;
const ANSWER_SHAPE = /(?<![\p{L}\p{N}_])[1-9][a-d](?:[\s,]+[1-9][a-d])+(?![\p{L}\p{N}_])/iu;

function replyShapeShown(lines: readonly string[], several: boolean): boolean {
  return lines.some(
    (l) => !OPTION_LINE.test(l) && REPLY_SHAPE_LINE.test(l) && (!several || ANSWER_SHAPE.test(l)),
  );
}

// biome-ignore format: the Vietnamese words stay on the one line the language directive covers
const PICTURED = { screen: /(?<![\p{L}\p{N}_])(?:button|field|icon|tab|menu|dropdown|checkbox|screen|top\s+(?:left|right)|bottom\s+(?:left|right)|(?:left|right)\s+of|marked|nút|màn\s+hình|biểu\s+tượng|góc\s+(?:trên|dưới)|ô\s+(?:nhập|tìm|chọn)|đánh\s+dấu)(?![\p{L}\p{N}_])/iu, flow: /(?<![\p{L}\p{N}_])(?:(?:two|three|four|five|six|[2-9])\s+steps|step\s+by\s+step|shows?\s+how|(?:the|these|following)\s+steps(?!\s+(?:page|screen|tab|view|menu|panel|form|section|list|field|button))|(?:work)?flows?\b[^.\n]*?(?::|\bthen\b)|first\b[^\n]*(?:\n[^\n]*)?\bthen|then\b[^\n]*\b(?:then|finally)|(?:hai|ba|bốn|năm|sáu|[2-9])\s+bước|các\s+bước|từng\s+bước|quy\s+trình[^.\n]*?(?::|(?<![\p{L}\p{N}_])(?:rồi|sau\s+đó|tiếp\s+theo))|(?:,\s*rồi|rồi\s+(?:sang|đến|tới|qua|chuyển))[^\n]*?(?:,\s*rồi|rồi\s+(?:sang|đến|tới|qua|chuyển))|đầu\s+tiên[^\n]*sau\s+đó|sau\s+đó[^\n]*(?:sau\s+đó|cuối\s+cùng))(?![\p{L}\p{N}_])|(?:→|->)[^\n]*(?:→|->)/iu, choice: /(?<![\p{L}\p{N}_])(?:either\b[^.\n]*\bor|(?:two|three|2|3)\s+(?:ways|options|plans|choices|paths|approaches)|(?:plan|option)\s+(?:a|1|one)\b[\s\S]*?\b(?:plan|option)\s+(?:b|2|two)|one\s+way\b[^\n]*\b(?:another|the\s+other)\s+way|alternatively|we\s+(?:can|could)\s[^.\n?]*\bor|hoặc\s+là[^\n]*hoặc|(?:mình|chúng\s+(?:ta|em|tôi)|bên\s+em|em|ta)\s+(?:cũng\s+)?có\s+thể\s[^.\n?]*?(?<![\p{L}\p{N}_])hoặc|(?:hai|ba|2|3)\s+(?:cách|phương\s+án|lựa\s+chọn|hướng)|(?:phương\s+án|cách)\s+(?:1|một|a)\b[\s\S]*?(?:phương\s+án|cách)\s+(?:2|hai|b)|một\s+là[^\n]*hai\s+là)(?![\p{L}\p{N}_])/iu }; // i18n-allow: the Vietnamese words of a screen, of a flow and of a choice

export type ReplayVisual = (typeof SUPPORT_DRAFT_PICTURES)[number];

function pictureFindingsIn(
  text: string,
  asks: boolean,
  pictures: readonly ReplayVisual[],
): ShapeFinding[] {
  const said = wordsOnly(text);
  const found: ShapeFinding[] = [];
  if (!asks && PICTURED.screen.test(said) && !pictures.includes('marked_screenshot')) {
    found.push({
      rule: 'ROOM_REPLY_SCREEN_NO_PICTURE',
      problem:
        'it points at a screen with no marked screenshot: take it from a look (`support.look` with `mark`) and attach it',
    });
  }
  if (pictures.some((p) => p === 'diagram' || p === 'table')) return found;
  if (PICTURED.flow.test(said)) {
    found.push({
      rule: 'ROOM_REPLY_FLOW_NO_PICTURE',
      problem:
        'it walks a flow with no diagram or table: draw the steps as an image (`support.render`) and attach it',
    });
  } else if (!asks && PICTURED.choice.test(said)) {
    found.push({
      rule: 'ROOM_REPLY_CHOICE_NO_PICTURE',
      problem:
        'it lays out a choice in a sentence with no table: put its options in rows as an image (`support.render`) and attach it, or ask it as one block',
    });
  }
  return found;
}

const recommendationIn = (lines: readonly string[]): string | undefined =>
  lines.find((l) => !OPTION_LINE.test(l) && RECOMMENDS.test(l));

function afterRecommending(line: string): string {
  const found = RECOMMENDS.exec(line);
  return found ? line.slice(found.index + found[0].length) : '';
}

function uncostedIn(options: readonly string[], recommendation: string | undefined): string[] {
  const picked = recommendation
    ? /(?<![\p{L}\p{N}_])([1-9]|[a-d])(?![\p{L}\p{N}_])/iu.exec(
        afterRecommending(recommendation),
      )?.[1]
    : undefined;
  const bare = options.filter(
    (l) => !COSTED.test(l) && OPTION_ID.exec(l)?.[1]?.toLowerCase() !== picked?.toLowerCase(),
  );
  return picked || bare.length > 1 ? bare : [];
}

function contextOnTheQuestionLine(head: readonly string[]): boolean {
  const sentences = wordsOnly(head.join('\n')).match(SENTENCE) ?? [];
  const asking = sentences.findIndex(asksInSentence);
  return asking > 0;
}

export function shapeFindingsIn(
  text: string,
  maxLines: number = REPLY_MAX_LINES,
  pictures?: readonly ReplayVisual[],
): ShapeFinding[] {
  const found: ShapeFinding[] = [];
  const lines = linesOf(text);
  if (outcomeNotFirst(lines)) {
    found.push({
      rule: 'ROOM_REPLY_OUTCOME_NOT_FIRST',
      problem:
        'it opens on a greeting, an announcement or what you did: the first line is the outcome',
    });
  }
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
  const questions = lines.filter((l) => NUMBERED_QUESTION.test(l));
  const several = questions.length >= 2 && lines.some((l) => LETTERED.test(l));
  const choices = several ? options.filter((l) => !NUMBERED_QUESTION.test(l)) : options;
  const recommendation = recommendationIn(lines);
  if (asks && recommendation && !REASONED.test(afterRecommending(recommendation))) {
    found.push({
      rule: 'ROOM_REPLY_NO_REASON',
      problem: 'it recommends an answer with no reason: `I recommend <option>: <why>`, in one line',
    });
  }
  const bare = choices.length >= 2 ? uncostedIn(choices, recommendation) : [];
  if (bare.length > 0) {
    found.push({
      rule: 'ROOM_REPLY_OPTION_NO_COST',
      problem: `${bare.length} option line(s) say no cost: each option that is not the recommended one carries its cost in a few words, \`1) option - cost\``,
    });
  }
  if (asks && options.length >= 2 && !replyShapeShown(lines, several)) {
    found.push({
      rule: 'ROOM_REPLY_NO_ANSWER_SHAPE',
      problem: several
        ? "it asks several questions and shows no reply line: end the block with how to answer, `Reply 1a 2b`, in the room's language"
        : "its block shows no reply line: end it with how to answer, `Reply 1 or 2`, in the room's language",
    });
  }
  const long = choices.filter((l) => wordsIn(l) > OPTION_WORDS_MAX);
  if (long.length > 0) {
    found.push({
      rule: 'ROOM_REPLY_OPTION_LONG',
      problem: `${long.length} option line(s) run over ${OPTION_WORDS_MAX} words: an option and its cost in a few words`,
    });
  }
  const firstOption = lines.findIndex((l) => options.includes(l));
  if (
    options.length >= 2 &&
    (firstOption > 1 || contextOnTheQuestionLine(lines.slice(0, firstOption)))
  ) {
    found.push({
      rule: 'ROOM_REPLY_BACKGROUND_FIRST',
      problem: 'it puts background above the question: the block opens on the question itself',
    });
  }
  if (pictures) found.push(...pictureFindingsIn(text, asks, pictures));
  return found;
}

export function replyShapeIn(
  text: string,
  maxLines: number = REPLY_MAX_LINES,
  pictures?: readonly ReplayVisual[],
): string[] {
  return shapeFindingsIn(text, maxLines, pictures).map((f) => f.problem);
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
  'Reply 1 or 2',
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

export const isQuestion = (text: string): boolean =>
  decisionsIn(wordsOnly(text)) > 0 || asksIn(text);

export function measureReplay(replies: readonly ReplayReply[]): ReplayMeasure {
  const broken = replies
    .map((r) => ({ id: r.id, problems: replyShapeIn(r.text, REPLY_MAX_LINES, r.images) }))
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

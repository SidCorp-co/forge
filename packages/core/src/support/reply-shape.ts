// The shape REQ-112 asks of a room post (guide `room-reply`): read by draft_check, counted over a replay set; refuses nothing.

import type { ReleaseReplayShape } from '@forge/contracts/release-page';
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
import { outcomeNotFirst, teases } from './reply-lead.js';
import { decisionsIn } from './reply-patterns.js';
import { blockFlowIn, choiceIn, screenIn } from './reply-pictured.js';

export { REPLY_MAX_LINES, ROOM_REPLY_SHAPE };

export const OPTION_WORDS_MAX = 14;

export const roomReplyMaxLines = (kind: string): number =>
  kind === 'operations' ? OPERATIONS_REPLY_MAX_LINES : REPLY_MAX_LINES;

const OPTION_LINE = BLOCK_OPTION_LINE;
const CHOICE_WORDS =
  /(?<![\p{L}\p{N}_])(?:either|or|alternatively|two (?:ways|options)|one way|another way|hoặc|hay là|hay|một là|cách một|cách hai)(?![\p{L}\p{N}_])/iu; // i18n-allow: the Vietnamese words of a choice
const SENTENCE = /(?:[^.?!\n]|[.?!](?=[^\s.?!]))+[.?!]*/gu;

const VI_ASK_WORDS =
  'anh\\s+(?:chọn|duyệt|quyết|cho\\s+phép|xác\\s+nhận)(?!\\s+(?:đã|rồi|xong)(?![\\p{L}\\p{N}_]))|chọn\\s+(?:một|giúp|cho)|duyệt\\s+hay|có\\s+cho\\s+phép|em\\s+đề\\s+xuất|cho\\s+em\\s+biết|vui\\s+lòng\\s+(?:chọn|duyệt|cho\\s+biết)'; // i18n-allow: Vietnamese ask words, never one the person already did ('anh duyệt đã chạy')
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
  (ASK_REQUEST.test(sentence) && !/(?<![\p{L}\p{N}_])được\s+rồi(?![\p{L}\p{N}_])/iu.test(sentence)); // i18n-allow: a Vietnamese 'can now', which states and asks nothing

const askSentencesIn = (text: string): string[] =>
  (text.match(SENTENCE) ?? []).filter(asksInSentence);

const LINK = /\bhttps?:\/\/[^\s)\]>]+?(?=[.,;!?]*(?:[\s)\]>]|$))/giu;
export const wordsOnly = (text: string): string => text.replace(LINK, 'link');

export const choiceInProse = (text: string): boolean =>
  optionLinesIn(text).length < 2 &&
  askSentencesIn(wordsOnly(text)).some((q) => CHOICE_WORDS.test(q));
const TABLE_LINE = /^\s*\|.*\|\s*$/u;

const linesOf = (text: string): string[] => text.split('\n').filter((l) => l.trim().length > 0);

export const lineCountIn = (text: string): number => linesOf(text).length;

const BULLET_LINE = /^\s*[-*•]\s+\S/u;

const lineAsks = (line: string): boolean => {
  const said = wordsOnly(line);
  return (
    !OPTION_LINE.test(line) &&
    !teases(said) &&
    (decisionsIn(said) > 0 || askSentencesIn(said).length > 0)
  );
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

const VI_REASON = 'vì|để|bởi|do'; // i18n-allow: the Vietnamese words of a reason

const REASON_WORD = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:because|since|as|so|${VI_REASON})\\s+[\\p{L}\\p{N}]`,
  'iu',
);
const REASON_MARK = /^[\s(]*(?:[:—–,(]|-\s)\s*/u;
const REASON_AFTER = /^.*?(?:[:—–,(]|\s-\s)\s*/u;
const wordsOf = (text: string): string[] =>
  text.toLocaleLowerCase('vi').match(/[\p{L}\p{N}]+/gu) ?? [];
const PICKED_ID = '\\(?(?:[1-9][a-d]?|[a-d])\\)?(?![\\p{L}\\p{N}_])';
// biome-ignore format: the Vietnamese words stay on the one line the language directive covers
const PICKED = new RegExp(`^[\\s:—–-]*(?:(?:option|phương\\s+án|cách|lựa\\s+chọn)\\s+)?${PICKED_ID}(?:\\s*[,&/]?\\s*\\(?[1-9][a-d]?\\)?(?![\\p{L}\\p{N}_]))*`, 'iu'); // i18n-allow: the Vietnamese words naming an option

function reasonGiven(afterWord: string, options: readonly string[]): boolean {
  const picked = PICKED.exec(afterWord);
  const rest = picked ? afterWord.slice(picked[0].length) : afterWord.replace(/^[\s:—–-]+/u, '');
  if (REASON_WORD.test(rest)) return true;
  const mark = (picked ? REASON_MARK : REASON_AFTER).exec(rest);
  if (!mark) return false;
  const said = wordsOf(rest.slice(mark[0].length));
  return said.length >= 2 && !options.some((o) => said.every((w) => wordsOf(o).includes(w)));
}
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

export type ReplayVisual = (typeof SUPPORT_DRAFT_PICTURES)[number];

/** Who posts: a room agent holds a room session's tools, a project master posts through REST and a Forge Box. */
export type PictureVoice = 'agent' | 'master';

export interface PicturePost {
  projectId: string;
  rid?: string | undefined;
  thread?: string | undefined;
  voiced?: boolean | undefined;
}

export const MASTER_SHOT = 'shot.png';

export function masterAttachCall(post?: PicturePost): string {
  const told = post?.voiced === false;
  const body = JSON.stringify({
    rid: post?.rid ?? '<room>',
    thread: post?.thread ?? '<thread>',
    ...(told ? { facts: '<this draft, as facts>' } : { text: '<this draft>' }),
    attachments: [{ target: 'checkout', path: MASTER_SHOT }],
  });
  const door = told ? 'master-tells' : 'master-posts';
  return `forge-runner api projects/${post?.projectId ?? '<projectId>'}/support/${door} -X POST -d '${body}'`;
}

const TABLE_PAGE =
  'data:text/html,<table border=1 cellpadding=8><tr><td>1</td><td>Open Settings</td></tr><tr><td>2</td><td>Tap Printer</td></tr></table>';

function masterHow(post?: PicturePost): { screen: string; flow: string; choice: string } {
  const open = (url: string) =>
    `\`forge-runner api projects/${post?.projectId ?? '<projectId>'}/boxes -X POST -d '{"mode":"browser","url":"${url}"}'\`, whose \`box.id\` is <box>`;
  const shootAndPost = `shoot it into your checkout (\`forge-runner box act <box> -- screenshot "$PWD/${MASTER_SHOT}"\`), ${post?.voiced === false ? "hand it to the room's agent, who shows it" : 'post with it'} (\`${masterAttachCall(post)}\`), then close the box (\`forge-runner api boxes/<box>/close -X POST\`)`;
  return {
    screen: `open a Forge Box on that page (${open('<the page>')}), mark the spot (\`forge-runner box mark <box> --selector '<css>' --label '<few words>'\`), ${shootAndPost}`,
    flow: `write the steps as rows of a table and open them in a Forge Box (${open(TABLE_PAGE)}), ${shootAndPost}`,
    choice: `write its options as rows of a table and open them in a Forge Box (${open(TABLE_PAGE)}), ${shootAndPost}; or ask it as one block`,
  };
}

const AGENT_HOW = {
  screen: 'take it from a look (`support.look` with `mark`) and post it in `shots`',
  flow: 'draw the steps as an image (`support.render`) and post it in `shots`',
  choice:
    'put its options in rows as an image (`support.render`) and post it in `shots`, or ask it as one block',
};

function pictureFindingsIn(
  text: string,
  asks: { any: boolean; block: boolean; options: readonly string[] },
  pictures: readonly ReplayVisual[],
  voice: PictureVoice,
  post?: PicturePost,
): ShapeFinding[] {
  const said = wordsOnly(text);
  const how = voice === 'master' ? masterHow(post) : AGENT_HOW;
  const found: ShapeFinding[] = [];
  if (!asks.block && screenIn(said) && !pictures.includes('marked_screenshot')) {
    found.push({
      rule: 'ROOM_REPLY_SCREEN_NO_PICTURE',
      problem: `it points at a screen with no marked screenshot: ${how.screen}`,
    });
  }
  if (pictures.some((p) => p === 'diagram' || p === 'table')) return found;
  if (blockFlowIn(said, asks.options.map(wordsOnly))) {
    found.push({
      rule: 'ROOM_REPLY_FLOW_NO_PICTURE',
      problem: `it walks a flow with no diagram or table: ${how.flow}`,
    });
  } else if (!asks.any && choiceIn(said)) {
    found.push({
      rule: 'ROOM_REPLY_CHOICE_NO_PICTURE',
      problem: `it lays out a choice in a sentence with no table: ${how.choice}`,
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
  voice: PictureVoice = 'agent',
  post?: PicturePost,
): ShapeFinding[] {
  const found: ShapeFinding[] = [];
  const lines = linesOf(text);
  if (outcomeNotFirst(lines, asksIn(text))) {
    found.push({
      rule: 'ROOM_REPLY_OUTCOME_NOT_FIRST',
      problem:
        'its first line states no outcome (a greeting, an announcement, a topic or what you did): lead with what is now true',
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
  if (asks && recommendation && !reasonGiven(afterRecommending(recommendation), options)) {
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
  if (pictures) {
    const reading = { any: asks, block: options.length >= 2, options };
    found.push(...pictureFindingsIn(text, reading, pictures, voice, post));
  }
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
  pictures: { owed: number; carried: number };
}

const PICTURE_RULES: ReadonlySet<ShapeRule> = new Set([
  'ROOM_REPLY_SCREEN_NO_PICTURE',
  'ROOM_REPLY_FLOW_NO_PICTURE',
  'ROOM_REPLY_CHOICE_NO_PICTURE',
]);

export const owesPicture = (text: string): boolean =>
  shapeFindingsIn(text, REPLY_MAX_LINES, []).some((f) => PICTURE_RULES.has(f.rule));

export function shapeDays(
  posts: readonly { at: Date; text: string; pictured?: number }[],
): ShapeDay[] {
  const days = new Map<string, ShapeDay>();
  for (const p of posts) {
    const day = p.at.toISOString().slice(0, 10);
    const d = days.get(day) ?? {
      day,
      posts: 0,
      met: 0,
      share: 0,
      broke: {},
      pictures: { owed: 0, carried: 0 },
    };
    const found = shapeFindingsIn(p.text);
    d.posts += 1;
    if (found.length === 0) d.met += 1;
    for (const f of found) d.broke[f.rule] = (d.broke[f.rule] ?? 0) + 1;
    if (owesPicture(p.text)) {
      d.pictures.owed += 1;
      if ((p.pictured ?? 0) > 0) d.pictures.carried += 1;
    }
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

export function replyShapeCounts(texts: readonly string[]): ReleaseReplayShape {
  const lines = texts.map(lineCountIn);
  const asks = texts.filter(isQuestion);
  return {
    replies: texts.length,
    questions: asks.length,
    questionsInShape: asks.filter((t) => replyShapeIn(t).length === 0).length,
    medianLines: median(lines),
    longestLines: Math.max(0, ...lines),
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

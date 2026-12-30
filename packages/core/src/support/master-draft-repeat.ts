// An ask on line 3 of an earlier post sat past the first-words cut, and the same person was asked twice (FB-1737);
// a second numbered ask beside an unanswered one made a bare "1" answer both (FB-1801).

import { REPLY_SHAPE_LINE } from './reply-audit/hard-shape.js';
import { asksIn, optionLinesIn } from './reply-shape.js';

export interface PostedLine {
  tool: string | null;
  projectId: string;
  forProject: string | null;
  at: Date;
  text: string | null;
  kind?: string | null;
  actorKind?: string | null;
  label?: string | null;
}

export interface OpenAsk {
  at: Date;
  text: string;
  askLines: string[];
  asked: string[];
}

export const REPEATED_ASK = 'ROOM_REPLY_REPEATED_ASK';
export const SECOND_OPEN_ASK = 'ROOM_REPLY_SECOND_OPEN_ASK';
const WHOLE_UP_TO = 600;
const SHARED_WORDS = 2;
const MENTION = /(?:^|[\s(])@([\w.-]{2,})/gu;
const WORD = /[\p{L}\p{N}]{4,}/gu;
const COMMON = new Set(
  'please could would should with this that these those have from your what when which there here them they will into about just also still need want know then than'.split(
    ' ',
  ),
);
const VI_WORDS =
  'trên dưới việc được không những trong nhưng hoặc muốn giúp ngay đang chưa thêm hiện sang bằng cùng luôn phải người nhiều theo xong'; // i18n-allow: Vietnamese function words, never a subject
const VI_COMMON = new Set(VI_WORDS.split(' '));
const LETTERED_ANSWER = /(?<![\p{L}\p{N}_])[1-9][a-d](?![\p{L}\p{N}_])/iu;

const mentionsIn = (text: string): string[] => [
  ...new Set([...text.matchAll(MENTION)].map((m) => String(m[1]).toLowerCase())),
];

const wordsOf = (text: string): Set<string> =>
  new Set(
    (text.toLowerCase().normalize('NFC').match(WORD) ?? []).filter(
      (w) => !COMMON.has(w) && !VI_COMMON.has(w),
    ),
  );

const askLinesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && asksIn(l));

export function openAsksOf(projectId: string, lines: readonly PostedLine[]): OpenAsk[] {
  return unansweredAsks(
    lines.filter(
      (l) => l.tool === 'master_post' && (l.forProject ?? l.projectId) === projectId && l.text,
    ),
    lines,
  );
}

/** The poster's own posts that ask, still unanswered by whom they asked (anyone, where they named nobody). */
export function unansweredAsks(
  own: readonly PostedLine[],
  lines: readonly PostedLine[],
): OpenAsk[] {
  const said = lines.filter((l) => l.kind === 'message_in' && l.actorKind === 'member');
  return own
    .filter((l) => l.text && asksIn(l.text))
    .map((l) => {
      const text = l.text as string;
      return { at: l.at, text, askLines: askLinesOf(text), asked: mentionsIn(text) };
    })
    .filter(({ at, asked }) => {
      const later = said.filter((s) => s.at > at);
      return asked.length === 0
        ? later.length === 0
        : !later.some((s) => asked.includes(s.label?.trim().toLowerCase() ?? ''));
    });
}

export const openAskShown = (a: OpenAsk): string =>
  a.text.length <= WHOLE_UP_TO || a.askLines.length === 0
    ? a.text.replace(/\s*\n\s*/gu, ' / ')
    : a.askLines.join(' / ');

const askWordsOf = (a: OpenAsk): Set<string> =>
  wordsOf(a.askLines.length > 0 ? a.askLines.join(' ') : a.text);

const sharesSubject = (words: Set<string>, a: OpenAsk): boolean =>
  [...words].filter((w) => askWordsOf(a).has(w)).length >= SHARED_WORDS;

/** A question whose options are numbered lines: a bare "1" is its answer. */
export const numberedAskIn = (text: string): boolean =>
  asksIn(text) && optionLinesIn(text).length >= 2;

/** Several questions in one block, answered "1a 2b": the fold this check advises. */
const foldedAskIn = (text: string): boolean =>
  text.split('\n').some((l) => REPLY_SHAPE_LINE.test(l) && LETTERED_ANSWER.test(l));

export function repeatedAskFlag(draft: string, open: readonly OpenAsk[]): string | null {
  if (!asksIn(draft) || foldedAskIn(draft)) return null;
  const asked = mentionsIn(draft);
  const words = wordsOf(draft);
  const hit = open.find((a) => {
    const samePerson =
      asked.length === 0 ? a.asked.length === 0 : asked.some((n) => a.asked.includes(n));
    return samePerson && sharesSubject(words, a);
  });
  if (!hit) return null;
  const who = hit.asked.length > 0 ? hit.asked.map((n) => `@${n}`).join(', ') : 'the room';
  return `${REPEATED_ASK}: you asked ${who} the same at ${hit.at.toISOString()} and no answer came: wait, or follow up on that post instead of asking again; nothing is refused`;
}

/** A second, different numbered question while one of the same poster waits in the thread (ISS-2287 c51). */
export function secondOpenAskFlag(draft: string, open: readonly OpenAsk[]): string | null {
  if (!numberedAskIn(draft)) return null;
  const asked = mentionsIn(draft);
  const words = wordsOf(draft);
  const hit = open.find(
    (a) =>
      numberedAskIn(a.text) &&
      (asked.length === 0 || a.asked.length === 0 || asked.some((n) => a.asked.includes(n))) &&
      !sharesSubject(words, a),
  );
  if (!hit) return null;
  const question = hit.askLines.length > 0 ? hit.askLines.join(' / ') : openAskShown(hit);
  return `${SECOND_OPEN_ASK}: your numbered question at ${hit.at.toISOString()} "${question}" is still unanswered in this thread, and this draft asks another one, so a bare "1" would answer both: fold the two into one block, each question numbered and its options lettered (1a, 1b, 2a, 2b), ending "Reply 1a 2b", or wait for that answer before you ask; nothing is refused`;
}

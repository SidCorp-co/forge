// The room incident reader (REQ-138), a script over recorded text; its phrasings are `room-incident-phrases.json`.
// Its limit: those phrasings and no others, and "this one" said of a colleague reads as the agent.

import type { RoomIncidentLine, RoomIncidentSignal } from '@forge/contracts/room-incidents';
import phrases from './room-incident-phrases.json' with { type: 'json' };

export interface RoomLine extends RoomIncidentLine {
  who: 'member' | 'agent';
  authorKey: string | null;
  addressed?: 'you' | 'others' | 'nobody' | undefined;
  replyTo?: string | null | undefined;
}

const DAY_MS = 86_400_000;
export const REPEAT_WINDOW_MS = 7 * DAY_MS;
const SAME_QUESTION = 0.6;
const QUESTION_WORDS_MIN = 3;

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\u0111/g, 'd')
    .replace(/\u0110/g, 'D');

function own(text: string): string {
  return text
    .normalize('NFC')
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .filter((l) => !/^\s*>/.test(l))
    .join('\n')
    .replace(/\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_`~]/g, '')
    .toLowerCase();
}

const clausesOf = (text: string) =>
  text
    .split(/[.,!?;:\n…]+/u)
    .map((c) => c.trim())
    .filter(Boolean);

const B = '(?<![\\p{L}\\p{N}])';
const E = '(?![\\p{L}\\p{N}])';

const PARTS: Record<string, string> = { ...phrases.parts, B, E };
const sourceOf = (phrase: string): string =>
  phrase.replace(/(?<!\\p)\{([A-Z]+)\}/g, (_, name: string) => {
    const part = PARTS[name];
    if (part === undefined) throw new Error(`room-incident-phrases.json names no part {${name}}`);
    return sourceOf(part);
  });

function spoken(phrase: string) {
  const source = sourceOf(phrase);
  const marked = new RegExp(source, 'iu');
  const bare = new RegExp(fold(source), 'iu');
  return (line: string) => (fold(line) === line ? bare : marked).test(line);
}

const GIVEN = phrases.given.map(spoken);

const ASKED_AGAIN = phrases.askedAgain.map(spoken);

const GIVEN_ENGLISH = [
  /\bi(?:'ve|\s+have)?\s+already\s+(?:told|answered|replied|said|explained)\b/i,
  /\bi(?:'ve|\s+have)?\s+already\s+(?:sent|gave|given|shared|provided)\s+(?:\w+\s+){0,3}?(?:you|it|that|this|them|those)\b/i,
  /\balready\s+(?:answered\s+(?:this|that|it)|told\s+you|sent\s+you|gave\s+you)\b/i,
  /\b(?:why|stop)\b.{0,30}\bask(?:ing|ed)?\b.{0,20}\bagain\b/i,
  /\byou\s+(?:keep\s+asking|(?:have\s+)?(?:already\s+)?asked\s+(?:me\s+)?(?:this|that|it)\s+(?:already|before|twice))\b/i,
];

const AGENT = phrases.agent.map(spoken);

const ILL_SAID = phrases.illSaidOfTheAgent.map(spoken);

const COMPLAINT = phrases.complaint.map(spoken);

const COMPLAINT_ENGLISH = [
  /\b(?:you(?:'re|\s+are)|this\s+(?:bot|agent|thing)\s+is|it(?:'s|\s+is))\s+(?:so\s+|really\s+|completely\s+|totally\s+)?(?:useless|hopeless|frustrating|annoying)\b/i,
  /\b(?:waste|wasting)\s+(?:of\s+)?(?:my|our)\s+time\b/i,
  /\bgoing\s+(?:a?round)\s+in\s+circles\b/i,
  /\b(?:fed\s+up|sick\s+of)\s+(?:with\s+)?(?:you|this\s+(?:bot|agent)|the\s+bot)\b/i,
];

const some = (tests: readonly ((s: string) => boolean)[], lines: readonly string[]) =>
  lines.some((l) => tests.some((t) => t(l)));
const matches = (tests: readonly RegExp[], line: string) => tests.some((t) => t.test(line));

export function memberSignalOf(
  text: string,
  addressed: RoomLine['addressed'] = 'nobody',
): Exclude<RoomIncidentSignal, 'question_repeated'> | null {
  const line = own(text);
  const clauses = clausesOf(line);
  const whole = [line.replace(/\s+/g, ' ')];
  const ofAgent = some(AGENT, whole);
  const complains =
    some(COMPLAINT, whole) ||
    matches(COMPLAINT_ENGLISH, line) ||
    (ofAgent && some(ILL_SAID, clauses));
  if (complains && (addressed !== 'others' || ofAgent)) return 'complaint';
  if (addressed === 'others') return null;
  const given = some(GIVEN, clauses) || some(ASKED_AGAIN, whole) || matches(GIVEN_ENGLISH, line);
  return given ? 'answer_already_given' : null;
}

const REQUEST = phrases.request.map(spoken);
const REQUEST_ENGLISH = [
  /\b(?:please|could\s+you|can\s+you)\s+(?:confirm|choose|tell|send|let\s+me\s+know|approve)\b/i,
];

const FILLER = new Set(
  'em anh chi minh ban oi nhe nha the vay thi la co khong ko cua cho voi va hay hoac gium giup ho a da vang roi nay do duoc please the a an is are do does you your we our to of or and it this that can could'.split(
    ' ',
  ),
);

export const wordsOf = (sentence: string) =>
  new Set(
    fold(sentence)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 0 && !FILLER.has(w)),
  );

export function questionsOf(text: string): { text: string; words: Set<string> }[] {
  const sentences = own(text)
    .split(/(?<=[?？])|[.!\n]+/u)
    .map((s) => s.trim())
    .filter(Boolean);
  return sentences
    .filter((s) => /[?？]$/u.test(s) || some(REQUEST, [s]) || matches(REQUEST_ENGLISH, s))
    .map((s) => ({ text: s, words: wordsOf(s) }))
    .filter((q) => q.words.size >= QUESTION_WORDS_MIN);
}

export function sameQuestion(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const numbers = (s: ReadonlySet<string>) => [...s].filter((w) => /\d/.test(w)).sort();
  const [na, nb] = [numbers(a), numbers(b)];
  if (na.join(' ') !== nb.join(' ')) return false;
  const shared = [...a].filter((w) => b.has(w)).length;
  return (2 * shared) / (a.size + b.size) >= SAME_QUESTION;
}

const ms = (l: RoomIncidentLine) => new Date(l.at).getTime();

function answeredBetween(first: RoomLine, again: RoomLine, lines: readonly RoomLine[]): boolean {
  return lines.some(
    (l) =>
      l.who === 'member' &&
      ms(l) > ms(first) &&
      ms(l) < ms(again) &&
      (l.thread === first.thread ||
        l.thread === again.thread ||
        (first.messageId !== null && l.replyTo === first.messageId)) &&
      memberSignalOf(l.text, l.addressed) === null,
  );
}

export function firstAskOf(post: RoomLine, lines: readonly RoomLine[]): RoomLine | null {
  const asked = questionsOf(post.text);
  if (asked.length === 0) return null;
  const before = lines
    .filter(
      (l) =>
        l.who === 'agent' &&
        l.messageId !== post.messageId &&
        ms(l) < ms(post) &&
        ms(post) - ms(l) <= REPEAT_WINDOW_MS,
    )
    .sort((a, b) => ms(a) - ms(b));
  for (const earlier of before) {
    const repeats = questionsOf(earlier.text).some((q) =>
      asked.some((again) => sameQuestion(q.words, again.words)),
    );
    if (repeats && !answeredBetween(earlier, post, lines)) return earlier;
  }
  return null;
}

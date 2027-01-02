// ISS-2418 c4: a word approves only the act it names, and only as a plain yes, read failing closed.

import LEXICON from './word-lexicon.json' with { type: 'json' };

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function namesTerm(text: string | null, term: string): boolean {
  if (!text || term.trim() === '') return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped(term.trim())}($|[^\\p{L}\\p{N}_])`, 'iu').test(
    text,
  );
}

export function namesRuling(
  text: string | null,
  ruling: { act: string; environment: string },
): boolean {
  const words = ruling.act.split(/[^\p{L}\p{N}_]+/u).filter((w) => [...w].length >= 4);
  return [ruling.environment, ...words].some((term) => namesTerm(text, term));
}

export type WordReading = 'yes' | 'question' | 'not_a_yes';

const WORDS = /[\p{L}\p{N}']+/gu;
const FORBIDDING = LEXICON.forbidding;
const ASKING_FIRST = new Set(LEXICON.askingFirst);
const ASKING_LAST = new Set(LEXICON.askingLast);
const ASKING_TAIL = new Set(LEXICON.askingTail);
const STATE_BEFORE_OK = new Set(LEXICON.stateBeforeOk);

const phrase = (words: readonly string[], p: string) => {
  const parts = p.split(' ');
  return words.some((_, i) => parts.every((w, j) => words[i + j] === w));
};

const asks = (lower: string, words: readonly string[]) => {
  const first = words[0] ?? '';
  const last = words[words.length - 1] ?? '';
  const beforeLast = words[words.length - 2] ?? '';
  return (
    lower.includes('?') ||
    ASKING_FIRST.has(first) ||
    (first === 'do' && /^(you|we|i|they)$/.test(words[1] ?? '')) ||
    LEXICON.askingAnywhere.some((p) => phrase(words, p)) ||
    ASKING_LAST.has(last) ||
    (ASKING_LAST.has(beforeLast) && ASKING_TAIL.has(last))
  );
};

const assents = (words: readonly string[]) =>
  LEXICON.assenting.some((p) => phrase(words, p)) &&
  !words.some((w, i) => /^(ok|okay|fine)$/.test(w) && STATE_BEFORE_OK.has(words[i - 1] ?? ''));

export function readWord(text: string | null): WordReading {
  const lower = (text ?? '').toLowerCase().normalize('NFC').replace(/[’`]/g, "'");
  const words = lower.match(WORDS) ?? [];
  if (words.length === 0 || FORBIDDING.some((p) => phrase(words, p))) return 'not_a_yes';
  if (asks(lower, words)) return 'question';
  if (LEXICON.waiting.some((p) => phrase(words, p))) return 'not_a_yes';
  return assents(words) ? 'yes' : 'not_a_yes';
}

// Read only to flag a promise to the owner, never to rewrite or refuse the text (ISS-2042 c2).

import { AFTER_A_DAY, laterDaysIn } from './promise-days.js';
import { LATER_DAY_REFUSED, NO_WAIT, PROMISE, WAIT } from './promise-vocabulary.js';

const LOCAL_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

const spoken = (text: string) =>
  text
    .normalize('NFC')
    .replace(/’/g, "'")
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/["“][^"”\n]*["”]/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\b(jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.\s+(?=\d)/gi, '$1 ')
    .split('\n')
    .filter((l) => !/^\s*>/.test(l))
    .join('\n');

const waits = (sentence: string | undefined) =>
  sentence !== undefined && WAIT.test(sentence.replace(NO_WAIT, ' ').replace(AFTER_A_DAY, ' '));

export function laterDayPromised(text: string, said: Date): string | null {
  const local = said.getTime() + LOCAL_OFFSET_MS;
  const today = local - (local % DAY_MS);
  const sentences = spoken(text)
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const [i, sentence] of sentences.entries()) {
    if (!PROMISE.test(sentence) || LATER_DAY_REFUSED.test(sentence)) continue;
    const day = laterDaysIn(sentence, today).at(-1);
    if (day === undefined) continue;
    if ([sentence, sentences[i - 1], sentences[i + 1]].some(waits)) continue;
    return new Date(day).toISOString().slice(0, 10);
  }
  return null;
}

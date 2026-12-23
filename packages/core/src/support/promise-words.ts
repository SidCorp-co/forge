// Read only to flag a promise to the owner, never to rewrite or refuse the text (ISS-2042 c2).

import { DATE_CUE, NO_WAIT, PROMISE, TOMORROW, WAIT } from './promise-vocabulary.js';

const LOCAL_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;
const YEARLESS_AHEAD_MS = 62 * DAY_MS;

const dayText = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const spoken = (text: string) =>
  text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/["“][^"”\n]*["”]/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .split('\n')
    .filter((l) => !/^\s*>/.test(l))
    .join('\n');

function laterDayIn(sentence: string, now: Date): string | null {
  const local = now.getTime() + LOCAL_OFFSET_MS;
  const today = dayText(local);
  const found: string[] = TOMORROW.test(sentence) ? [dayText(local + DAY_MS)] : [];
  for (const m of sentence.matchAll(/(?<![\d-])(\d{4}-\d{2}-\d{2})(?![\d-])/g)) {
    if (m[1] && !Number.isNaN(Date.parse(m[1]))) found.push(m[1]);
  }
  for (const m of sentence.matchAll(/(?<![\d/.])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?![\d/])/g)) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    if (day < 1 || day > 31 || month < 1 || month > 12) continue;
    if (day <= month && !m[3] && !DATE_CUE.test(sentence.slice(0, m.index).slice(-12))) continue;
    const at = (year: number) => Date.UTC(year, month - 1, day);
    const year = new Date(local).getUTCFullYear();
    if (m[3]) found.push(dayText(at(Number(m[3]))));
    else {
      const next = [year, year + 1].map(at).find((ms) => dayText(ms) >= today);
      if (next !== undefined && next - local <= YEARLESS_AHEAD_MS) found.push(dayText(next));
    }
  }
  return (
    found
      .filter((d) => d > today)
      .sort()
      .at(-1) ?? null
  );
}

const waits = (sentence: string | undefined) =>
  sentence !== undefined && WAIT.test(sentence.replace(NO_WAIT, ' '));

export function laterDayPromised(text: string, now: Date): string | null {
  const sentences = spoken(text)
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const [i, sentence] of sentences.entries()) {
    const day = laterDayIn(sentence, now);
    if (!day || !PROMISE.test(sentence)) continue;
    if ([sentence, sentences[i - 1], sentences[i + 1]].some(waits)) continue;
    return day;
  }
  return null;
}

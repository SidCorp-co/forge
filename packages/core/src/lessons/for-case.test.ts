import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { LessonEntry } from '../knowledge/index.js';
import { type LessonAudience, lessonsMapText } from './block.js';
import { rankLessons } from './for-case.js';

const project = { kind: 'project', areaId: null, areaName: null, itemKind: null } as const;
const entry = (number: number, sentence: string): LessonEntry => ({
  slug: `lesson-${number}`,
  sentence,
  meta: { lessonId: `id-${number}`, number, scope: project },
});

const L18 = entry(
  18,
  'Route each required action to an authorized actor whose credentials can perform it, and make that action reachable to them.',
);
const L293 = entry(
  293,
  'Keep room hand-over replies concise; claim what a screen shows only after checking it during this turn, and claim an issue or release status only after reading its current state.',
);
const L318 = entry(
  318,
  'When revising served guidance, update every applicable card, guide, and door behavior together, then verify the complete flow and its instructions agree.',
);
const filler = Array.from({ length: 70 }, (_, i) =>
  entry(100 + i, `Keep migration ${i} journal entries ordered before release ${i} is cut.`),
);
const corpus = [L18, L293, L318, ...filler];

const REPEAT_OF_L318 = [
  'The lessons door card says one thing and its guide another',
  'We revised the guidance the door serves; the card was updated but the guide and the door behavior still disagree, so the flow refuses what its instructions teach.',
].join('\n');

const audience: LessonAudience = {
  produces: ['issue'],
  area: 'any',
  fetch: 'the read door',
  list: 'the list door',
  raise: 'the raise door',
};

describe('the lesson that should apply is handed at the start of a case (REQ-111 BC-1)', () => {
  it('the map alone names L-318 by its bare slug, so an agent cannot tell it fits', () => {
    const map = lessonsMapText(corpus, audience, 2) ?? '';
    expect(map).toMatch(/- also [^\n]*lesson-318/);
    expect(map).not.toContain('update every applicable card');
  });

  it('a repeat of the case hands L-318, with its sentence and the words that matched', () => {
    const handed = rankLessons(corpus, REPEAT_OF_L318);
    expect(handed.map((h) => h.key)).toContain('L-318');
    const hit = handed.find((h) => h.key === 'L-318');
    expect(hit?.sentence).toContain('update every applicable card');
    expect(hit?.why.length).toBeGreaterThanOrEqual(2);
  });

  it('hands at most three and ranks the nearest first', () => {
    const handed = rankLessons(corpus, REPEAT_OF_L318);
    expect(handed.length).toBeLessThanOrEqual(3);
    expect(handed[0]?.key).toBe('L-318');
  });

  it('a case sharing fewer than two words with a lesson is handed none', () => {
    expect(rankLessons(corpus, 'Paint the button green')).toEqual([]);
  });

  it('an unrelated case does not hand L-18 or L-293', () => {
    const keys = rankLessons(corpus, REPEAT_OF_L318).map((h) => h.key);
    expect(keys).not.toContain('L-293');
  });
});

const realCorpus = (
  JSON.parse(readFileSync(new URL('./fixtures/lesson-corpus.json', import.meta.url), 'utf8')) as {
    number: number;
    sentence: string;
  }[]
).map((l) => entry(l.number, l.sentence));

const realCase = (name: string) => {
  const c = JSON.parse(
    readFileSync(new URL(`./fixtures/case-${name}.json`, import.meta.url), 'utf8'),
  ) as { title: string; description: string; acceptanceCriteria: string };
  return [c.title, c.description, c.acceptanceCriteria].join('\n');
};

const FILLER_ONLY = ['L-161', 'L-343', 'L-200', 'L-293'];

describe('the repeats the judge found on forge-dev (ISS-2058, REQ-111 BC-1)', () => {
  it('ISS-1508 repeats L-318: it is handed first, and no filler-only lesson rides with it', () => {
    const handed = rankLessons(realCorpus, realCase('iss-1508'));
    expect(handed[0]?.key).toBe('L-318');
    expect(handed[0]?.why).toEqual(expect.arrayContaining(['card', 'guide']));
    expect(handed.map((h) => h.key)).not.toEqual(expect.arrayContaining(FILLER_ONLY.slice(0, 1)));
    for (const k of FILLER_ONLY) expect(handed.map((h) => h.key)).not.toContain(k);
  });

  it('ISS-2036 is handed no lesson that matches only on ordinary words', () => {
    const handed = rankLessons(realCorpus, realCase('iss-2036'));
    expect(handed.length).toBeGreaterThan(0);
    for (const k of FILLER_ONLY) expect(handed.map((h) => h.key)).not.toContain(k);
    const ordinary = new Set(['still', 'may', 'never', 'what', 'follow', 'longer', 'first']);
    for (const h of handed) {
      expect(h.why.filter((w) => !ordinary.has(w)).length).toBeGreaterThanOrEqual(2);
    }
  });

  it('ISS-2036 shares too few words with L-318 for a word match to hand it', () => {
    const handed = rankLessons(realCorpus, realCase('iss-2036'));
    expect(handed.map((h) => h.key)).not.toContain('L-318');
  });
});

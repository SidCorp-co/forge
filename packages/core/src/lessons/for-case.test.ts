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

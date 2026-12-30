// ISS-2096 c30, c31, c33 (FB-1722, FB-1802, L-448): the steward's reading, the grouping and the triage
// routing page state one rule: a lesson is knowledge, only one naming a Forge step still needing a
// change is filed and then routed as work, and a draft turned down for its newer version alone is no error.
// @direct-test-of packages/core/src/steward/lessons-step.ts
// @direct-test-of packages/core/drizzle/migrations/0915_a_lesson_reaches_forge_only_for_a_step_and_a_lesson_born_item_corrects_nothing.sql

import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { groupingPrompt } from './lessons-pass.js';
import { REPLACED_DRAFT_WORDS, STEP_WORDS, stepPrompt, stepReadingSchema } from './lessons-step.js';

const flat = (s: string) => s.split(/\s+/).join(' ');
const owed = {
  id: 'lesson-1',
  number: 58,
  sentence: 'Before sending a conclusion, re-read the item it is about.',
  corrections: [
    { id: 'c-1', source: 'suggestion_rejected' as const, reason: 'Wrong route and a Beta key.', repeat: false },
    { id: 'c-2', source: 'suggestion_rejected' as const, reason: 'Replaced by version a353dc5a.', repeat: false },
  ],
  reasons: ['Wrong route and a Beta key.', 'Replaced by version a353dc5a.'],
  repeats: 0,
  about: 'process' as const,
  output: null,
};

describe("the steward reads a lesson's corrections for a Forge step (c30, c31)", () => {
  it('asks which corrections are errors and which step, if any, still needs changing', () => {
    const asked = stepPrompt(owed);
    expect(asked).toContain(STEP_WORDS);
    expect(asked).toContain(REPLACED_DRAFT_WORDS);
    expect(asked).toContain('c-2 [suggestion_rejected]: Replaced by version a353dc5a.');
    expect(STEP_WORDS).toContain('A lesson is knowledge the next agent reads, never an issue.');
    expect(STEP_WORDS).toContain('`step` is null and the lesson stays knowledge');
  });

  it('reads a reading that names no step as one, never as unreadable', () => {
    const read = stepReadingSchema.parse({ reason: "They correct an agent's own judgement." });
    expect(read.errors).toEqual([]);
    expect(read.step ?? null).toBeNull();
  });

  it('the grouping rejects a draft turned down only for its newer version', () => {
    const asked = groupingPrompt({ corrections: [], lessons: [], modules: [] });
    expect(asked).toContain(`${REPLACED_DRAFT_WORDS} Reject the first.`);
  });
});

describe('the triage routing page routes a lesson-born item as work (c33)', () => {
  const page = flat(seededTeaching().get('guide-feedback-triage-routing')?.body ?? '');

  it('says what such an item is, how it is routed and that it corrects nothing', () => {
    for (const said of [
      'An item the lessons pass filed',
      'A lesson is knowledge, and only one naming such a step is filed (L-448)',
      'never decline it for coming from a lesson',
      'it neither repeats a lesson nor starts one',
    ]) {
      expect(page, said).toContain(said);
    }
    expect(seededTeaching().get('guide-feedback-triage-routing')?.version).toBe(8);
  });
});

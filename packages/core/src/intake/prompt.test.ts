// @direct-test-of packages/core/src/intake/prompt.ts
// @direct-test-of packages/core/drizzle/migrations/0997_the_intake_assistant_prompt_is_taught_from_knowledge.sql
// REQ-140 BC-1 (ISS-2286 c20): what the intake assistant is told is a taught text, filled from the contracts.
import type { ContentLanguageView } from '@forge/contracts/content-language';
import { INTAKE_LIMITS } from '@forge/contracts/intake-drafts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { forgetTeaching, provideTeachingReader } from '../knowledge/teaching.js';
import { seededReader, seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { intakeSystemPrompt } from './prompt.js';

const MIGRATION = '0997_the_intake_assistant_prompt_is_taught_from_knowledge';
const SLUGS = ['intake-system-prompt', 'intake-triage-feedback', 'intake-triage-requirement'];
const LANGUAGE: ContentLanguageView = {
  contentLanguage: 'vi',
  keepTermsInEnglish: [],
  source: 'document',
  revision: 1,
};

beforeEach(() => {
  forgetTeaching();
  provideTeachingReader(seededReader);
});
afterEach(() => provideTeachingReader(null));

describe('the intake system prompt is a taught text', () => {
  it('is seeded by its migration, each slug once', () => {
    const seeded = seededTeaching(MIGRATION);
    for (const slug of SLUGS) expect(seeded.get(slug)?.body, slug).toBeTruthy();
  });

  it.each(['requirement', 'feedback'] as const)(
    'fills every placeholder for a %s and names its kind, fields and limits',
    async (kind) => {
      const prompt = await intakeSystemPrompt(kind, LANGUAGE);
      expect(prompt).not.toMatch(
        /\{(what|fields|options_min|options_max|blocks|line|triage|language|triage_shape)\}/,
      );
      expect(prompt).toContain(`of at most ${INTAKE_LIMITS.line} characters`);
      expect(prompt).toContain(`[${INTAKE_LIMITS.optionsMin}-${INTAKE_LIMITS.optionsMax} of`);
      expect(prompt).toContain(kind === 'requirement' ? '  - criterion:' : '  - severity:');
      expect(prompt.includes('- Leave out "triage".')).toBe(kind === 'requirement');
    },
  );
});

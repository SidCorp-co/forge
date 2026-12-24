import { describe, expect, it } from 'vitest';
import { suggestionSystemPrompt } from './suggest-answer.js';

describe('the suggested-answer prompt (REQ-41 BC-2)', () => {
  for (const choice of [false, true]) {
    it(`tells a ${choice ? 'choice' : 'free-text'} draft to recommend on a thin record and keeps decline for what only the person holds`, () => {
      const text = suggestionSystemPrompt(
        { contentLanguage: 'en', keepTermsInEnglish: [], source: 'default' },
        choice,
      );
      // planted: the earlier text read "Where the record does not settle the question, decline instead of guessing"
      expect(text).not.toMatch(/decline instead of guessing/);
      expect(text).toMatch(/Always recommend/);
      expect(text).toMatch(/A thin record is not a reason to decline/);
      expect(text).toMatch(/what it lacks/);
    });
  }
});

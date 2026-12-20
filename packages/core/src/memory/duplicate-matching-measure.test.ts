// @direct-test-of packages/core/src/memory/duplicate-matching-report.ts
import { describe, expect, it } from 'vitest';
import {
  compareMeasures,
  type DuplicateCorpus,
  lexicalEmbedder,
  measureDuplicates,
} from './duplicate-matching-measure.js';

const corpus: DuplicateCorpus = {
  pairs: [
    { a: 'login page crashes on submit', b: 'sign-in screen freezes after pressing send' },
    { a: 'export csv is empty', b: 'csv export returns an empty file' },
  ],
  distractors: [
    'the page crashes on load',
    'dark mode colours are wrong',
    'rename a project fails',
  ],
};

// a stand-in model that knows paraphrases: both texts of a pair map to one direction
const paraphraseAware = async (texts: string[]) =>
  texts.map((t) => {
    const v = [0, 0, 0, 0];
    if (/login|sign-in|submit/.test(t)) v[0] = 1;
    else if (/csv/.test(t)) v[1] = 1;
    else if (/dark/.test(t)) v[2] = 1;
    else v[3] = 1;
    return v;
  });

describe('ISS-1548: duplicate matching is measured on known duplicates', () => {
  it('reads perfect recall off an embedder that matches paraphrases', async () => {
    const m = await measureDuplicates('after', corpus, paraphraseAware);
    expect(m).toMatchObject({ pairs: 2, recallAt1: 1, mrr: 1 });
  });

  it('reads a weaker figure off the keyword baseline, and compare names the gain', async () => {
    const before = await measureDuplicates('keyword', corpus, lexicalEmbedder);
    const after = await measureDuplicates('model', corpus, paraphraseAware);
    expect(before.mrr).toBeLessThan(after.mrr);
    expect(compareMeasures(before, after).mrr).toBeGreaterThan(0);
  });

  it('refuses a corpus with no pairs, an empty text, or two reports of different corpora', async () => {
    await expect(
      measureDuplicates('x', { pairs: [], distractors: [] }, lexicalEmbedder),
    ).rejects.toThrow('no pairs');
    await expect(
      measureDuplicates('x', { pairs: [{ a: ' ', b: 'b' }], distractors: [] }, lexicalEmbedder),
    ).rejects.toThrow('pair 0 has an empty text');
    const one = await measureDuplicates(
      'x',
      { pairs: [corpus.pairs[0] as never], distractors: [] },
      lexicalEmbedder,
    );
    const two = await measureDuplicates('y', corpus, lexicalEmbedder);
    expect(() => compareMeasures(one, two)).toThrow('different corpora');
  });
});

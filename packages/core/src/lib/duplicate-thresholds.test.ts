// ISS-1988: the near-duplicate cosines are per embedding model, calibrated on forge-dev's own rows.
// @direct-test-of packages/core/src/lib/duplicate-thresholds.ts

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { duplicateThresholdsFor } from './duplicate-thresholds.js';

const corpus = JSON.parse(
  readFileSync(
    new URL('../../tests/fixtures/forge-dev-search-corpus.json', import.meta.url),
    'utf8',
  ),
) as {
  measured: {
    duplicateFullCosine: number[];
    memoryPairCosine: { a: string; b: string; sameSource: boolean; cosine: number }[];
    knowledgeNearestOtherCosine: number[];
  };
};
const m = corpus.measured;
const E5 = 'intfloat/multilingual-e5-small';
const distinct = m.memoryPairCosine.filter((p) => p.sameSource);

/** The groups the same-source rows form when every pair at or over `threshold` is one subject. */
const subjectGroups = (threshold: number): number => {
  const rows = [...new Set(distinct.flatMap((p) => [p.a, p.b]))];
  const root = new Map(rows.map((r) => [r, r]));
  const find = (r: string): string => {
    const p = root.get(r) as string;
    return p === r ? r : find(p);
  };
  for (const p of distinct) if (p.cosine >= threshold) root.set(find(p.a), find(p.b));
  return new Set(rows.map(find)).size;
};

describe('duplicateThresholdsFor (ISS-1988)', () => {
  it('keeps the eight distinct knowledge rows eight subjects under e5, where 0.85 chained them into two', () => {
    const t = duplicateThresholdsFor(E5).memory;
    expect(subjectGroups(t)).toBe(8); // the eight same-source knowledge rows; the policy row has no pair
    expect(subjectGroups(0.85)).toBeLessThanOrEqual(2);
    expect(Math.max(...distinct.map((p) => p.cosine))).toBeLessThan(t);
  });

  it('still reads every routed duplicate as one subject', () => {
    expect(Math.min(...m.duplicateFullCosine)).toBeGreaterThanOrEqual(
      duplicateThresholdsFor(E5).memory,
    );
  });

  it('refuses a knowledge write as held for at most two in a hundred entries, where 0.85 refused 106 of 107', () => {
    const near = m.knowledgeNearestOtherCosine;
    const held = (t: number) => near.filter((c) => c > t).length;
    expect(held(0.85)).toBeGreaterThan(100);
    expect(held(duplicateThresholdsFor(E5).knowledge)).toBeLessThanOrEqual(2);
  });

  it('keeps 0.85 for the hosted models and refuses a model nobody calibrated, naming it', () => {
    expect(duplicateThresholdsFor('text-embedding-3-small')).toEqual({
      memory: 0.85,
      knowledge: 0.85,
    });
    expect(() => duplicateThresholdsFor('BAAI/bge-m3')).toThrow(
      /EMBEDDINGS_MODEL=BAAI\/bge-m3 has no calibrated cosine thresholds/,
    );
  });
});

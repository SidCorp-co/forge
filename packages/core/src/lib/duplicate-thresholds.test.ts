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
  measuredBgeM3: {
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
      memoryIdentical: 0.95,
      knowledge: 0.85,
    });
    expect(() => duplicateThresholdsFor('sentence-transformers/all-MiniLM-L6-v2')).toThrow(
      /EMBEDDINGS_MODEL=sentence-transformers\/all-MiniLM-L6-v2 has no calibrated cosine thresholds/,
    );
  });
});

describe('duplicateThresholdsFor under BAAI/bge-m3 (ISS-1988, measured 2026-12-21)', () => {
  const BGE = 'BAAI/bge-m3';
  const b = corpus.measuredBgeM3;

  it('keeps every distinct same-source curated row its own subject, where the e5 threshold would never join a reworded one', () => {
    const t = duplicateThresholdsFor(BGE).memory;
    const same = b.memoryPairCosine.filter((p) => p.sameSource);
    expect(same.length).toBeGreaterThan(50);
    expect(Math.max(...same.map((p) => p.cosine))).toBeLessThan(t);
    expect(t).toBeLessThan(duplicateThresholdsFor(E5).memory);
  });

  it('joins a write to another entry only on near-identical text: the field pair at 0.75 and every reworded duplicate stay apart (ISS-2363)', () => {
    for (const model of [BGE, E5, 'text-embedding-3-small']) {
      const t = duplicateThresholdsFor(model);
      expect(t.memoryIdentical).toBeGreaterThan(t.memory);
    }
    const identical = duplicateThresholdsFor(BGE).memoryIdentical;
    expect(0.76).toBeLessThan(identical);
    expect(Math.max(...corpus.measuredBgeM3.duplicateFullCosine)).toBeLessThan(identical);
  });

  it('refuses a knowledge write as held for at most two in a hundred entries, where 0.80 refused twelve', () => {
    const near = b.knowledgeNearestOtherCosine;
    const held = (t: number) => near.filter((c) => c > t).length;
    expect(held(0.8)).toBeGreaterThan(10);
    expect(held(duplicateThresholdsFor(BGE).knowledge)).toBeLessThanOrEqual(2);
  });
});

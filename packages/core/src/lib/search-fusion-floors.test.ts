// @direct-test-of packages/core/src/db/schema-types.ts

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MEMORY_EMBEDDING_DIM } from '../db/schema-types.js';
import {
  ISSUE_SEMANTIC_FLOOR,
  ITEM_SEMANTIC_FLOOR,
  SEMANTIC_FLOOR,
  semanticFloorsFor,
} from './search-fusion.js';

const corpus = JSON.parse(
  readFileSync(
    new URL('../../tests/fixtures/forge-dev-search-corpus.json', import.meta.url),
    'utf8',
  ),
) as {
  measured: {
    duplicateFullCosine: number[];
    duplicateTitleToRootCosine: number[];
    memoryParaphraseCosine: number[];
    nonsenseTopCosine: Record<'memory' | 'knowledge' | 'issue' | 'feedback', number[]>;
    meanRowsPassedPerNonsenseQuery: Record<string, Record<string, number>>;
  };
  measuredBgeM3: {
    duplicateFullCosine: number[];
    duplicateTitleToRootCosine: number[];
    memoryParaphraseCosine: number[];
    nonsenseTopCosine: Record<'memory' | 'knowledge' | 'issue' | 'feedback', number[]>;
    meanRowsPassedPerNonsenseQuery: Record<string, Record<string, number>>;
  };
};
const m = corpus.measured;
const b = corpus.measuredBgeM3;
const share = (values: number[], floor: number) =>
  values.filter((v) => v >= floor).length / values.length;
const E5 = 'intfloat/multilingual-e5-small';
const BGE = 'BAAI/bge-m3';

describe('semanticFloorsFor (ISS-1988)', () => {
  it('reads the bge-m3 dimension the vector columns hold after the re-embed', () => {
    expect(MEMORY_EMBEDDING_DIM).toBe(1024);
  });

  it('finds at least eight in nine judged paraphrases of a curated memory row, with no shared word', () => {
    expect(share(m.memoryParaphraseCosine, semanticFloorsFor(E5).memory)).toBeGreaterThanOrEqual(
      8 / 9,
    );
  });

  it('keeps nonsense out of the stores where it floods: issue copies and feedback items pass under one row a query on average', () => {
    const f = semanticFloorsFor(E5);
    // the mean rows a nonsense query passes, as measured at the floor in force (fixture `measured`)
    expect(m.meanRowsPassedPerNonsenseQuery.issue?.[String(f.issue)]).toBeLessThan(1);
    expect(m.meanRowsPassedPerNonsenseQuery.feedback?.[String(f.item)]).toBeLessThan(5);
    expect(share(m.nonsenseTopCosine.issue, f.issue)).toBeLessThanOrEqual(1 / 16);
  });

  it('finds every routed duplicate by its full text and nineteen in twenty by its title alone', () => {
    const f = semanticFloorsFor(E5);
    expect(share(m.duplicateFullCosine, f.item)).toBe(1);
    expect(share(m.duplicateTitleToRootCosine, f.item)).toBeGreaterThanOrEqual(0.95);
  });

  it('read red where the floors sit over the corpus: the first calibration (0.87 to 0.89) cut half of the title-only duplicates and most paraphrases', () => {
    expect(share(m.duplicateTitleToRootCosine, 0.89)).toBeLessThan(0.6);
    expect(share(m.memoryParaphraseCosine, 0.87)).toBeLessThan(0.4);
  });

  it('would have passed e5 nonsense at the hosted floors, which is the defect', () => {
    for (const top of Object.values(m.nonsenseTopCosine).map((v) => Math.min(...v))) {
      expect(top).toBeGreaterThan(SEMANTIC_FLOOR);
    }
    expect(ISSUE_SEMANTIC_FLOOR).toBeLessThan(ITEM_SEMANTIC_FLOOR);
  });

  it('keeps the hosted floors for the hosted models', () => {
    expect(semanticFloorsFor('text-embedding-3-small')).toEqual({
      knowledge: SEMANTIC_FLOOR,
      memory: ISSUE_SEMANTIC_FLOOR,
      issue: ISSUE_SEMANTIC_FLOOR,
      item: ITEM_SEMANTIC_FLOOR,
    });
  });

  it('refuses a model nobody calibrated, naming it', () => {
    expect(() => semanticFloorsFor('sentence-transformers/all-MiniLM-L6-v2')).toThrow(
      /EMBEDDINGS_MODEL=sentence-transformers\/all-MiniLM-L6-v2 has no calibrated/,
    );
  });
});

describe('semanticFloorsFor under BAAI/bge-m3 (ISS-1988, measured 2026-12-21)', () => {
  const f = semanticFloorsFor(BGE);

  it('is a family of its own, whatever the host path names it', () => {
    expect(semanticFloorsFor('BAAI/bge-m3')).toEqual(semanticFloorsFor('bge-m3'));
    expect(f).not.toEqual(semanticFloorsFor(E5));
  });

  it('finds every judged paraphrase of a curated memory row, with no shared word', () => {
    expect(b.memoryParaphraseCosine).toHaveLength(9);
    expect(share(b.memoryParaphraseCosine, f.memory)).toBe(1);
  });

  it('passes no nonsense query in any store but feedback, and under five items a query there', () => {
    for (const [store, floor] of [
      ['memory', f.memory],
      ['knowledge', f.knowledge],
      ['issue', f.issue],
    ] as const) {
      expect(share(b.nonsenseTopCosine[store], floor), store).toBe(0);
    }
    expect(b.meanRowsPassedPerNonsenseQuery.feedback?.[String(f.item)]).toBeLessThan(5);
    expect(share(b.nonsenseTopCosine.feedback, f.item)).toBeLessThanOrEqual(3 / 16);
  });

  it('finds every routed duplicate by its full text and nineteen in twenty by its title alone', () => {
    expect(share(b.duplicateFullCosine, f.item)).toBe(1);
    expect(share(b.duplicateTitleToRootCosine, f.item)).toBeGreaterThanOrEqual(0.95);
  });

  it('would pass every nonsense query at e5 floors and miss every paraphrase: the floors are not interchangeable', () => {
    expect(share(b.memoryParaphraseCosine, semanticFloorsFor(E5).memory)).toBe(0);
    expect(share(m.nonsenseTopCosine.memory, f.memory)).toBe(1);
  });
});

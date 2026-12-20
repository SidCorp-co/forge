// @direct-test-of packages/core/src/db/schema-types.ts

import { describe, expect, it } from 'vitest';
import { MEMORY_EMBEDDING_DIM } from '../db/schema-types.js';
import {
  ISSUE_SEMANTIC_FLOOR,
  ITEM_SEMANTIC_FLOOR,
  SEMANTIC_FLOOR,
  semanticFloorsFor,
} from './search-fusion.js';

// measured on intfloat/multilingual-e5-small, 2026-12-20 (lib/search-fusion.ts:semanticFloorsFor)
const NONSENSE_TOP = 0.855;
const NONSENSE_TOP_EXCEPT_LOREM = 0.824;
/** The thinnest of the six known paraphrase pairs in tests/fixtures/duplicate-pairs.json. */
const PARAPHRASE_LOW = 0.839;

describe('semanticFloorsFor (ISS-1988)', () => {
  it('reads the e5 dimension the vector columns hold after the re-embed', () => {
    expect(MEMORY_EMBEDDING_DIM).toBe(384);
  });

  it('puts every e5 floor under the thinnest known paraphrase, so a paraphrase with no shared word is found', () => {
    const f = semanticFloorsFor('intfloat/multilingual-e5-small');
    for (const floor of [f.knowledge, f.issue, f.item]) {
      expect(floor).toBeLessThan(PARAPHRASE_LOW);
      expect(floor).toBeGreaterThan(NONSENSE_TOP_EXCEPT_LOREM);
    }
  });

  it('would have passed e5 nonsense at the hosted floors, which is the defect', () => {
    expect(NONSENSE_TOP).toBeGreaterThan(SEMANTIC_FLOOR);
    expect(NONSENSE_TOP).toBeGreaterThan(ISSUE_SEMANTIC_FLOOR);
    expect(NONSENSE_TOP).toBeGreaterThan(ITEM_SEMANTIC_FLOOR);
  });

  it('keeps the hosted floors for the hosted models', () => {
    expect(semanticFloorsFor('text-embedding-3-small')).toEqual({
      knowledge: SEMANTIC_FLOOR,
      issue: ISSUE_SEMANTIC_FLOOR,
      item: ITEM_SEMANTIC_FLOOR,
    });
  });

  it('refuses a model nobody calibrated, naming it', () => {
    expect(() => semanticFloorsFor('BAAI/bge-m3')).toThrow(
      /EMBEDDINGS_MODEL=BAAI\/bge-m3 has no calibrated/,
    );
  });
});

import { z } from 'zod';

const MIN_TOP_K = 1;
const MAX_TOP_K = 50;

export function clampTopK(topK: number | undefined): number {
  return Math.min(Math.max(topK ?? 10, MIN_TOP_K), MAX_TOP_K);
}

const RRF_K = 60;
const HYBRID_ALPHA = 0.5;

/** Floors are per model family (a cosine compares only inside one model) and sit above the top cosine of nonsense queries measured on forge-dev (`tests/fixtures/forge-dev-search-corpus.json`). */
export const SEMANTIC_FLOOR = 0.55;

export const ISSUE_SEMANTIC_FLOOR = 0.59;

export const ITEM_SEMANTIC_FLOOR = 0.6;

export interface SemanticFloors {
  knowledge: number;
  memory: number;
  issue: number;
  item: number;
}

const E5_FLOORS: SemanticFloors = { knowledge: 0.83, memory: 0.8, issue: 0.85, item: 0.85 };

const BGE_M3_FLOORS: SemanticFloors = { knowledge: 0.46, memory: 0.46, issue: 0.5, item: 0.5 };

const HOSTED_FLOORS: SemanticFloors = {
  knowledge: SEMANTIC_FLOOR,
  memory: ISSUE_SEMANTIC_FLOOR,
  issue: ISSUE_SEMANTIC_FLOOR,
  item: ITEM_SEMANTIC_FLOOR,
};

const FLOORS: Record<EmbeddingFamily, SemanticFloors> = {
  'bge-m3': BGE_M3_FLOORS,
  e5: E5_FLOORS,
  hosted: HOSTED_FLOORS,
};

const HOSTED_MODEL = /^(text-embedding-|gemini|.*\/gemini|voyage)/i;

export type EmbeddingFamily = 'bge-m3' | 'e5' | 'hosted';

export function embeddingFamilyOf(model: string): EmbeddingFamily {
  if (/bge-m3/i.test(model)) return 'bge-m3';
  if (/e5/i.test(model)) return 'e5';
  if (HOSTED_MODEL.test(model)) return 'hosted';
  throw new Error(
    `EMBEDDINGS_MODEL=${model} has no calibrated cosine thresholds: measure nonsense, paraphrases and distinct rows against it and add them to lib/search-fusion.ts:semanticFloorsFor and lib/duplicate-thresholds.ts:duplicateThresholdsFor`,
  );
}

export function semanticFloorsFor(model: string): SemanticFloors {
  return FLOORS[embeddingFamilyOf(model)];
}

export interface RankedList<T> {
  hits: readonly T[];
  weight: number;
}

export function fuseRanked<T extends { id: string; score: number }>(
  lists: readonly RankedList<T>[],
  limit: number,
): T[] {
  const scoreMap = new Map<string, { score: number; hit: T }>();
  for (const { hits, weight } of lists) {
    hits.forEach((hit, rank) => {
      const rrfScore = weight / (RRF_K + rank + 1); // rank is 0-based, RRF uses 1-based
      const existing = scoreMap.get(hit.id);
      if (existing) existing.score += rrfScore;
      else scoreMap.set(hit.id, { score: rrfScore, hit });
    });
  }
  return Array.from(scoreMap.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ score, hit }) => ({ ...hit, score }));
}

export const retiredSearchStrategy = z
  .never({
    error:
      'no search takes a strategy: each is a filter of the find door, which fuses its keyword and dense arms by rank (ISS-1256); send none',
  })
  .optional();

export const HYBRID_WEIGHTS = { semantic: HYBRID_ALPHA, keyword: 1 - HYBRID_ALPHA } as const;

export function fuseHybrid<T extends { id: string; score: number }>(
  semantic: T[],
  keyword: T[],
  limit: number,
): T[] {
  return fuseRanked(
    [
      { hits: semantic, weight: HYBRID_WEIGHTS.semantic },
      { hits: keyword, weight: HYBRID_WEIGHTS.keyword },
    ],
    limit,
  );
}

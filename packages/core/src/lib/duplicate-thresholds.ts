import { env } from './env.js';
import { embeddingFamilyOf } from './search-fusion.js';

/**
 * The cosines that decide, inside the memory path, that two texts are one subject. A cosine is only comparable inside one embedding model, so each is
 * set per model family (like `lib/search-fusion.ts:semanticFloorsFor`), never one number for all.
 */
export interface DuplicateThresholds {
  /** A curated memory reads close to another of its source: a write is warned of it, a model's extracted fact is not written beside it. */
  memory: number;
  /**
   * Two curated memories of one source hold near-identical text (ISS-2363): a write under a new ref
   * lands on the entry holding it, and recall folds them. Above `memory`, because a model's cosine
   * cannot tell a reworded subject from a related one (bge-m3 put two distinct field rows at 0.75), so
   * only near-identical text is joined without `updates` naming the entry.
   */
  memoryIdentical: number;
  /** A knowledge entry under a new slug holds the subject of a live entry (`KNOWLEDGE_SUBJECT_HELD`). */
  knowledge: number;
}

/**
 * Hosted 1536-dim models: 0.85 mirrors forge-agents.
 *
 * `intfloat/multilingual-e5-small` (ISS-1988, "query: " on both sides, measured 2026-12-20 on forge-dev's
 * own rows) packs every text into one upper band, so 0.85 reads distinct rows as one:
 * - memory: the nine curated rows sit 0.808 to 0.870 apart (fourteen of 28 same-source pairs at 0.85
 *   or more), where the 41 routed duplicate feedback items sit 0.894 to 0.978 from their roots. 0.85
 *   chained eight distinct knowledge rows into one subject; 0.89 sits above every distinct pair and
 *   at or under every known duplicate.
 * - knowledge: long bodies sit tighter still: of 107 non-lesson entries, 106 have another within 0.85,
 *   71 within 0.90, 27 within 0.92, two (one pair, dev-release and release-procedure) within 0.94.
 *   0.945 refuses only that pair; at 0.85 a write under almost any new slug was refused as held.
 *
 * `BAAI/bge-m3` (ISS-1988, no prefix, measured 2026-12-21 on forge-dev's rows, `measuredBgeM3` in the
 * fixture): a wide band, so the thresholds sit far under e5's:
 * - memory: the 78 same-source pairs of the 14 curated rows sit 0.404 to 0.698 apart; 0.75 is above
 *   every distinct pair and under a reworded row of one subject.
 * - knowledge: of 166 entries, 12 have another within 0.80, six within 0.85, two (one pair) within
 *   0.90 and none at 0.95. 0.90 refuses only that pair as held.
 */
const THRESHOLDS: Record<ReturnType<typeof embeddingFamilyOf>, DuplicateThresholds> = {
  hosted: { memory: 0.85, memoryIdentical: 0.95, knowledge: 0.85 },
  e5: { memory: 0.89, memoryIdentical: 0.97, knowledge: 0.945 },
  'bge-m3': { memory: 0.75, memoryIdentical: 0.95, knowledge: 0.9 },
};

/** The thresholds for `model`; a model nobody calibrated is refused by name (`embeddingFamilyOf`). */
export function duplicateThresholdsFor(model: string): DuplicateThresholds {
  return THRESHOLDS[embeddingFamilyOf(model)];
}

/** The thresholds for the model core is configured with. */
export const duplicateThresholds = (): DuplicateThresholds =>
  duplicateThresholdsFor(env.EMBEDDINGS_MODEL);

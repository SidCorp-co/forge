import { z } from 'zod';

const MIN_TOP_K = 1;
const MAX_TOP_K = 50;

export function clampTopK(topK: number | undefined): number {
  return Math.min(Math.max(topK ?? 10, MIN_TOP_K), MAX_TOP_K);
}

/** Standard RRF constant — higher k flattens the advantage of top ranks. */
const RRF_K = 60;
/** Dense-vector weight in hybrid fusion (keyword gets `1 - alpha`). */
const HYBRID_ALPHA = 0.5;

/**
 * The cosine similarity a dense hit must reach to count as a match in the find door; under it a hit
 * is only the nearest of what is there, and a find holding nothing else is a gap. A dense arm always
 * answers its nearest rows, and the embedding model sets every text near half-similar to every other:
 * measured on forge-dev (2026-11-16, knowledge recall), fourteen nonsense or off-topic queries
 * ("zzqx flarn vobble", "qzxv wbrlt", "xyzzy", "the quick brown fox jumps", a Vietnamese sentence
 * about a cat) topped out between 0.43 and 0.544, while queries naming what the project holds led at
 * 0.584 to 0.666 and a thin real match ("run slots" → a lesson on waiting for a slot) sat at 0.557.
 * 0.55 is the line between them; the 0.3 it replaces passed every nonsense query.
 */
export const SEMANTIC_FLOOR = 0.55;

/**
 * The floor of the find door's memory-backed arm (memory's semantic read: core's copies of the
 * issues, and memory's notes, decisions and knowledge copies), where `SEMANTIC_FLOOR` is the
 * knowledge arm's. Short issues, such as dropped "[judge K80 test] throwaway" ones, embed
 * near any token soup: measured on forge-dev after dev.700 (2026-11-17, memory semantic read over
 * issues), nonsense led at 0.561 ("zzqx flarn vobble"), 0.553 ("qzxv wbrlt"), 0.55 ("lorem ipsum
 * dolor"), 0.523 and 0.487, while narrow real queries led at 0.62 ("run slots") to 0.735 ("the
 * release waits for an approval"). 0.59 is the line between them. A knowledge copy under it is still
 * found by the knowledge arm, whose thinnest real match sits at 0.557. Memory's own search route
 * takes no floor from here.
 */
export const ISSUE_SEMANTIC_FLOOR = 0.59;

/**
 * The floor of the find door's item arms (requirements and feedback, over `item_embeddings`). A
 * short item embeds near token soup like a short issue does: measured on forge-dev at d369cb8b
 * (2026-11-17, feedback similar's top cosines), nonsense led at 0.562 ("lorem ipsum dolor"), 0.552
 * ("zzqx flarn vobble", which answered FB-289 and FB-197), 0.543 ("asdf qwer zxcv") and 0.54
 * ("qzxv wbrlt"), while real paraphrases led at 0.638 ("proposal card shows no summary") to 0.735
 * ("owner chat account not linked"). 0.6 is the line between them. Narrow literal queries ("run
 * slots" 0.575, "module map pillar" 0.57) sit inside the noise and are left under it on purpose: the
 * keyword arm finds a requirement by its title and a feedback item by its title or body when their
 * words are there.
 */
export const ITEM_SEMANTIC_FLOOR = 0.6;

/** The three dense-arm floors of the find door, for one embedding model. */
export interface SemanticFloors {
  knowledge: number;
  /** Curated memory: notes, policies, decisions and knowledge copies, a store of tens of rows. */
  memory: number;
  /** Core's copies of the issues, a store of thousands of rows. */
  issue: number;
  item: number;
}

/**
 * The floors above were measured on the 1536-dim hosted model and are that model's alone: a cosine
 * is only comparable inside one model. The `intfloat/multilingual-e5` family (ISS-1988, served by
 * text-embeddings-inference with `--default-prompt "query: "`, so core adds no prefix itself and
 * every text, stored or asked, carries the same one) packs every text into a narrow upper band, and
 * nonsense and the thinnest paraphrase overlap: no floor splits them everywhere, so each store's floor
 * is set where its own population allows (`tests/fixtures/forge-dev-search-corpus.json`, measured on
 * `multilingual-e5-small` 2026-12-20 from forge-dev's own records, "query: " on both sides):
 *
 * - memory: 9 curated rows. Eight paraphrases the judge wrote of them (no shared word) sit at 0.779 to
 *   0.863 (eight of nine at 0.805 or more); sixteen nonsense queries top out at 0.734 to 0.845 (fifteen
 *   at 0.799 or less). 0.80 finds eight of nine and passes one nonsense query ("lorem ipsum").
 * - knowledge: 328 rows. Nonsense tops 0.761 to 0.873 (15 of 16 at 0.804 or less); 0.83 passes the one
 *   ("lorem ipsum", 0.873) and 3.8 rows a nonsense query on average, 0.82 passes 8.6.
 * - issue copies: 2006 rows. Nonsense tops 0.774 to 0.86 and passes 14.8 rows a query at 0.83, 4.1 at
 *   0.84 and 0.7 at 0.85, which still passes a paraphrase of what the project works on (8 of 9).
 * - items: 500 feedback items with 41 routed duplicates. A duplicate and its root sit at 0.894 to
 *   0.978; a duplicate's title alone against its root's text at 0.817 to 0.941 (0.951 of them at 0.85
 *   or more). 0.85 passes 3.6 items a nonsense query where 0.83 passed 22.6.
 *
 * The first calibration (0.87 / 0.88 / 0.89) sat above the lowest paraphrase and cut it. A model not
 * named here is refused by name rather than read at a floor that was set for another.
 */
const E5_FLOORS: SemanticFloors = { knowledge: 0.83, memory: 0.8, issue: 0.85, item: 0.85 };

/**
 * `BAAI/bge-m3` (ISS-1988, owner ruling 2026-12-21: self-hosted on text-embeddings-inference, 1024
 * dims, no query prefix) spreads texts over a far wider band than e5: nonsense and thin paraphrase
 * separate. Measured 2026-12-21 on the same planted set (16 nonsense queries, the judge's 9
 * paraphrases of curated memory rows, 41 routed feedback duplicates) over forge-dev's own rows
 * (`tests/fixtures/forge-dev-search-corpus.json`, `measuredBgeM3`):
 *
 * - memory: nonsense tops out at 0.22 to 0.415 over 14 rows; the nine paraphrases sit 0.503 to 0.680
 *   (none shares a word with its row). 0.46 finds nine of nine and passes no nonsense.
 * - knowledge: 166 entries. Nonsense tops 0.26 to 0.426; 0.46 passes none (mean rows a query: 0).
 * - issue copies: 2017 titles. Nonsense tops 0.361 to 0.496; 0.50 passes none.
 * - items: 500 feedback items with 41 routed duplicates. A duplicate and its root sit 0.646 to 0.906
 *   (all 41 at 0.50 or more); a duplicate's title alone against its root's text 39 of 41 at 0.50. Nonsense
 *   tops 0.31 to 0.64 (one query, "xyzzy", sits at 0.64, two others at 0.50 or more); 0.50 passes 0.1
 *   items a nonsense query on average.
 */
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

/** The hosted-model families the 1536-dim floors were measured on. */
const HOSTED_MODEL = /^(text-embedding-|gemini|.*\/gemini|voyage)/i;

/** The embedding families core has calibrated a cosine for: every cosine threshold is per family. */
export type EmbeddingFamily = 'bge-m3' | 'e5' | 'hosted';

/** The family of `model`; a model nobody calibrated is refused, naming it and where to add it. */
export function embeddingFamilyOf(model: string): EmbeddingFamily {
  if (/bge-m3/i.test(model)) return 'bge-m3';
  if (/e5/i.test(model)) return 'e5';
  if (HOSTED_MODEL.test(model)) return 'hosted';
  throw new Error(
    `EMBEDDINGS_MODEL=${model} has no calibrated cosine thresholds: measure nonsense, paraphrases and distinct rows against it and add them to lib/search-fusion.ts:semanticFloorsFor and lib/duplicate-thresholds.ts:duplicateThresholdsFor`,
  );
}

/** Floors for `model`; a model nobody calibrated floors for is refused, naming it and where to add it. */
export function semanticFloorsFor(model: string): SemanticFloors {
  return FLOORS[embeddingFamilyOf(model)];
}

/** One ranked list a fusion takes, and its weight. */
export interface RankedList<T> {
  hits: readonly T[];
  weight: number;
}

/**
 * Weighted reciprocal-rank fusion of any number of ranked lists: each hit scores
 * `weight / (RRF_K + rank)` in each list it is in, summed. Scores of different kinds (a cosine, a
 * ts_rank) are never compared, only ranks. The first list a hit appears in gives the object kept.
 */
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

/**
 * `strategy`, which no search door takes since each is a filter of the find door (ISS-1256): the door
 * ranks every search one way, its keyword and dense arms fused by rank, so a strategy sent is refused
 * by name rather than dropped.
 */
export const retiredSearchStrategy = z
  .never({
    error:
      'no search takes a strategy: each is a filter of the find door, which fuses its keyword and dense arms by rank (ISS-1256); send none',
  })
  .optional();

/** The weights a keyword and a dense arm take in every hybrid fusion. */
export const HYBRID_WEIGHTS = { semantic: HYBRID_ALPHA, keyword: 1 - HYBRID_ALPHA } as const;

/**
 * Weighted reciprocal-rank fusion of a dense and a keyword list, the one fusion memory and the find
 * door share. The returned `score` is the fused RRF value.
 */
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

/**
 * Measures duplicate matching of an embedder on known duplicates (ISS-1548): for each known pair
 * (a, b), how highly does b rank among every other text when ranked by cosine to a. Run once with
 * the embedder before a change and once after, then `compareMeasures` reads the two reports.
 */

export interface DuplicateCorpus {
  /** Texts a person has confirmed say the same thing. */
  pairs: { a: string; b: string }[];
  /** Texts that are duplicates of nothing here; they are what a pair has to outrank. */
  distractors: string[];
}

export type Embedder = (texts: string[]) => Promise<number[][]>;

export interface DuplicateMeasure {
  label: string;
  pairs: number;
  recallAt1: number;
  recallAt5: number;
  /** Mean reciprocal rank of b in a's ranking. */
  mrr: number;
  /** Mean cosine of a duplicate pair, and the mean cosine of a to its nearest non-duplicate. */
  meanPairCosine: number;
  meanNearestOtherCosine: number;
}

export function cosine(x: number[], y: number[]): number {
  let dot = 0;
  let nx = 0;
  let ny = 0;
  for (let i = 0; i < x.length; i++) {
    const p = x[i] as number;
    const q = y[i] as number;
    dot += p * q;
    nx += p * p;
    ny += q * q;
  }
  return nx === 0 || ny === 0 ? 0 : dot / Math.sqrt(nx * ny);
}

/** Refuses a corpus that cannot be measured, naming what is wrong, rather than reporting a number over nothing. */
export function assertMeasurable(corpus: DuplicateCorpus): void {
  if (corpus.pairs.length === 0) {
    throw new Error('duplicate corpus has no pairs: nothing to measure');
  }
  corpus.pairs.forEach((p, i) => {
    if (!p.a?.trim() || !p.b?.trim()) {
      throw new Error(`duplicate corpus pair ${i} has an empty text`);
    }
  });
}

export async function measureDuplicates(
  label: string,
  corpus: DuplicateCorpus,
  embed: Embedder,
): Promise<DuplicateMeasure> {
  assertMeasurable(corpus);
  const texts = [...corpus.pairs.flatMap((p) => [p.a, p.b]), ...corpus.distractors];
  const vectors = await embed(texts);
  if (vectors.length !== texts.length) {
    throw new Error(`embedder answered ${vectors.length} vectors for ${texts.length} texts`);
  }
  let at1 = 0;
  let at5 = 0;
  let rr = 0;
  let pairCos = 0;
  let otherCos = 0;
  for (let i = 0; i < corpus.pairs.length; i++) {
    const a = vectors[2 * i] as number[];
    const bIndex = 2 * i + 1;
    const toB = cosine(a, vectors[bIndex] as number[]);
    // every text but a itself; a text of another pair or a distractor is a rival of b
    let better = 0;
    let nearestOther = -1;
    for (let j = 0; j < vectors.length; j++) {
      if (j === 2 * i || j === bIndex) continue;
      const c = cosine(a, vectors[j] as number[]);
      if (c > toB) better++;
      if (c > nearestOther) nearestOther = c;
    }
    if (better === 0) at1++;
    if (better < 5) at5++;
    rr += 1 / (better + 1);
    pairCos += toB;
    otherCos += nearestOther;
  }
  const n = corpus.pairs.length;
  return {
    label,
    pairs: n,
    recallAt1: at1 / n,
    recallAt5: at5 / n,
    mrr: rr / n,
    meanPairCosine: pairCos / n,
    meanNearestOtherCosine: otherCos / n,
  };
}

/** The change from a before report to an after report, per figure; positive means the after matches better. */
export function compareMeasures(before: DuplicateMeasure, after: DuplicateMeasure) {
  if (before.pairs !== after.pairs) {
    throw new Error(
      `reports measure different corpora (${before.pairs} vs ${after.pairs} pairs): run both over one file`,
    );
  }
  return {
    before: before.label,
    after: after.label,
    recallAt1: after.recallAt1 - before.recallAt1,
    recallAt5: after.recallAt5 - before.recallAt5,
    mrr: after.mrr - before.mrr,
    margin:
      after.meanPairCosine -
      after.meanNearestOtherCosine -
      (before.meanPairCosine - before.meanNearestOtherCosine),
  };
}

/** The keyword baseline: what a search over words alone sees, which is what every search does while embeddings are unavailable. */
export const lexicalEmbedder: Embedder = async (texts) => {
  const dims = 2048;
  return texts.map((t) => {
    const v = new Array<number>(dims).fill(0);
    for (const w of new Set(t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])) {
      let h = 2166136261;
      for (const ch of w) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 16777619) >>> 0;
      v[h % dims] = (v[h % dims] ?? 0) + 1;
    }
    return v;
  });
};

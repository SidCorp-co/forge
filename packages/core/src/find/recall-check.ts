// ISS-2005: paraphrases share no word with their precedent, so only the meaning arm can find them.

import { z } from 'zod';

export const RECALL_CHECK = 'embedding-recall';
export const RECALL_STORES = ['knowledge', 'memory'] as const;
export type RecallStore = (typeof RECALL_STORES)[number];
export const REQUIRED_NONSENSE = ['zebra saxophone volcano', 'asdf qwer zxcv'] as const;
const PARAPHRASES = 5;

const precedent = z.strictObject({
  key: z.string().trim().min(1),
  text: z.string().trim().min(1),
  paraphrases: z.array(z.string().trim().min(1)).length(PARAPHRASES),
});

const stores = {
  knowledge: precedent,
  memory: precedent,
  nonsense: z.array(z.string().trim().min(1)).min(REQUIRED_NONSENSE.length),
};

/** A corpus names its project by id, or by slug where one corpus serves every environment. */
export const recallCorpusSchema = z.union([
  z.strictObject({ projectId: z.uuid(), ...stores }),
  z.strictObject({ projectSlug: z.string().trim().min(1), ...stores }),
]);
export type RecallCorpus = z.infer<typeof recallCorpusSchema>;

export interface RecallAnswer {
  keys: readonly string[];
  unavailable?: string | undefined;
}
export type RecallSearcher = (store: RecallStore, query: string) => Promise<RecallAnswer>;

export interface RecallVerdict {
  check: typeof RECALL_CHECK;
  ok: boolean;
  failures: string[];
}

const words = (text: string) =>
  new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).map((w) => w.replace(/s$/, '')));

export function corpusFaults(corpus: RecallCorpus): string[] {
  const faults: string[] = [];
  for (const store of RECALL_STORES) {
    const held = words(corpus[store].text);
    for (const p of corpus[store].paraphrases) {
      const shared = [...words(p)].filter((w) => held.has(w));
      if (shared.length > 0) faults.push(`${store} paraphrase "${p}" shares ${shared.join(', ')}`);
    }
  }
  for (const q of REQUIRED_NONSENSE) {
    if (!corpus.nonsense.includes(q)) faults.push(`the nonsense queries leave out "${q}"`);
  }
  return faults;
}

const found = (keys: readonly string[], key: string) =>
  keys.some((k) => k === key || k.startsWith(key));

async function ask(search: RecallSearcher, store: RecallStore, q: string) {
  try {
    const answer = await search(store, q);
    return answer.unavailable
      ? { failed: `meaning search unavailable: ${answer.unavailable}` }
      : answer;
  } catch (err) {
    return { failed: `the request failed: ${(err as Error).message}` };
  }
}

export async function runRecallCheck(
  corpus: RecallCorpus,
  search: RecallSearcher,
): Promise<RecallVerdict> {
  const failures = corpusFaults(corpus).map((f) => `corpus: ${f}`);
  for (const store of RECALL_STORES) {
    const { key, paraphrases } = corpus[store];
    for (const q of paraphrases) {
      const a = await ask(search, store, q);
      if ('failed' in a) failures.push(`${store} "${q}": ${a.failed}`);
      else if (!found(a.keys, key)) failures.push(`${store} "${q}" missed ${key}`);
    }
    for (const q of corpus.nonsense) {
      const a = await ask(search, store, q);
      if ('failed' in a) failures.push(`${store} "${q}": ${a.failed}`);
      else if (a.keys.length > 0) failures.push(`${store} "${q}" matched ${a.keys.join(', ')}`);
    }
  }
  return { check: RECALL_CHECK, ok: failures.length === 0, failures };
}

let last: RecallVerdict | null = null;
export const recallCheckStatus = (): RecallVerdict | null => last;
export function recordRecallVerdict(v: RecallVerdict): RecallVerdict {
  last = v;
  return v;
}

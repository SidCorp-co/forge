/**
 * Measures duplicate matching on a file of known duplicates (ISS-1548). Before the model is
 * switched, record the baseline; after the re-embed, record the model; then compare.
 *
 *   pnpm --filter @forge/core memory:measure-duplicates run <corpus.json> --embedder keyword > before.json
 *   pnpm --filter @forge/core memory:measure-duplicates run <corpus.json> --embedder endpoint > after.json
 *   pnpm --filter @forge/core memory:measure-duplicates compare before.json after.json
 *
 * `endpoint` reads EMBEDDINGS_BASE_URL, EMBEDDINGS_MODEL, EMBEDDINGS_DIM and (optional)
 * EMBEDDINGS_API_KEY, the way core does. The corpus is `{ pairs: [{a, b}], distractors: [string] }`.
 */
import { readFileSync } from 'node:fs';
import { EmbeddingsClient } from '../integrations/llm/embeddings-client.js';
import {
  compareMeasures,
  type DuplicateCorpus,
  type DuplicateMeasure,
  lexicalEmbedder,
  measureDuplicates,
} from './duplicate-matching-measure.js';

function need(name: string): string {
  const v = process.env[name]?.trim();
  if (!v)
    throw new Error(`${name} is not set: the endpoint embedder takes it from the environment`);
  return v;
}

async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  if (cmd === 'compare') {
    const [b, a] = rest.map(
      (f) => JSON.parse(readFileSync(f as string, 'utf8')) as DuplicateMeasure,
    );
    if (!a || !b) throw new Error('compare takes <before.json> <after.json>');
    console.log(JSON.stringify(compareMeasures(b, a), null, 2));
    return;
  }
  if (cmd !== 'run' || !rest[0])
    throw new Error(
      'usage: run <corpus.json> --embedder keyword|endpoint | compare <before> <after>',
    );
  const corpus = JSON.parse(readFileSync(rest[0], 'utf8')) as DuplicateCorpus;
  const kind = rest[rest.indexOf('--embedder') + 1];
  if (kind === 'keyword') {
    console.log(
      JSON.stringify(await measureDuplicates('keyword', corpus, lexicalEmbedder), null, 2),
    );
    return;
  }
  if (kind !== 'endpoint') throw new Error(`--embedder ${kind ?? ''} is not keyword or endpoint`);
  const model = need('EMBEDDINGS_MODEL');
  const client = new EmbeddingsClient({
    baseUrl: need('EMBEDDINGS_BASE_URL'),
    apiKey: process.env.EMBEDDINGS_API_KEY || undefined,
    model,
    timeoutMs: 60_000,
    expectedDim: Number(need('EMBEDDINGS_DIM')),
  });
  const embed = async (texts: string[]) => {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 32)
      out.push(...(await client.embedBatch(texts.slice(i, i + 32))));
    return out;
  };
  console.log(JSON.stringify(await measureDuplicates(model, corpus, embed), null, 2));
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

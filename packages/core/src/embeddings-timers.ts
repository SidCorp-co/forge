// The embeddings timers: the sweep that fills rows written without a vector, and the stored-vector
// re-embed of ISS-1988. While the re-embed's window is open it runs one bounded slice every 15
// seconds, on the core that holds the job lock; a tick with no window open does nothing and costs
// no query. The job never fails the boot and never stops serving; its progress, the rows the model
// refused, and its failures are on `readEmbeddingsHealth`.

import { reembedTick } from './db/reembed-job.js';
import { reembedEmbedder } from './integrations/llm/index.js';
import { runKnowledgeEmbeddingBackfill } from './knowledge/index.js';
import { env } from './lib/env.js';
import { logger } from './lib/logger.js';
import { runEmbeddingBackfill } from './memory/index.js';
import type { Timer } from './schedules/index.js';

export const reembedTimer: Timer = {
  kind: 'process',
  name: 'embeddings.reembed',
  everyMs: 15_000,
  runAtStart: true,
  run: () =>
    reembedTick({
      databaseUrl: env.DATABASE_URL,
      environment: process.env,
      embedder: reembedEmbedder,
    }),
};

/** The memory half of the re-embed sweep, then the knowledge half unless the provider is down. */
export async function embeddingBackfillTick(): Promise<void> {
  const t0 = Date.now();
  const memory = await runEmbeddingBackfill();
  const knowledge = memory.aborted
    ? { reembedded: 0, itemsReembedded: 0, aborted: true }
    : await runKnowledgeEmbeddingBackfill();
  const result = {
    reembedded: memory.reembedded,
    knowledgeReembedded: knowledge.reembedded,
    itemsReembedded: knowledge.itemsReembedded,
    aborted: memory.aborted || knowledge.aborted,
    durationMs: Date.now() - t0,
  };
  if (
    result.reembedded > 0 ||
    result.knowledgeReembedded > 0 ||
    result.itemsReembedded > 0 ||
    result.aborted
  ) {
    logger.info(result, 'memory.backfill: sweep complete');
  }
}

import { RefusalError } from '../../lib/refusal.js';
import { EmbeddingsClient } from './embeddings-client.js';

/** The embedder the migrate process's re-embed step calls: the configured gateway at the target model and dimension. */
export function reembedEmbedder(target: { model: string; dim: number }) {
  const baseUrl = process.env.EMBEDDINGS_BASE_URL;
  const apiKey = process.env.EMBEDDINGS_API_KEY;
  if (!baseUrl || !apiKey) {
    throw new RefusalError(
      [
        {
          code: 'EMBEDDINGS_REEMBED_CONFIG',
          path: '',
          detail:
            'EMBEDDINGS_REEMBED_MODEL is set but EMBEDDINGS_BASE_URL or EMBEDDINGS_API_KEY is not: the re-embed has no gateway to call',
        },
      ],
      'EMBEDDINGS_REEMBED_CONFIG',
    );
  }
  const client = new EmbeddingsClient({
    baseUrl,
    apiKey,
    model: target.model,
    timeoutMs: Number(process.env.EMBEDDINGS_TIMEOUT_MS) || 30_000,
    expectedDim: target.dim,
  });
  return (texts: string[]) => client.embedBatch(texts);
}

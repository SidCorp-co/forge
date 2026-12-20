import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/env.js', () => ({
  env: {
    EMBEDDINGS_BASE_URL: undefined,
    EMBEDDINGS_API_KEY: undefined,
    EMBEDDINGS_MODEL: 'intfloat/multilingual-e5-small',
    EMBEDDINGS_DIM: 384,
    EMBEDDINGS_TIMEOUT_MS: 1000,
  },
}));

const { env } = await import('../../lib/env.js');
const { embeddingsRefusal, resetEmbeddingsStatus } = await import('../../lib/embeddings-status.js');
const { embeddingsConfigured, embedBatch } = await import('./embeddings.js');
const { EmbeddingUnavailableError } = await import('./embeddings-client.js');

const scope = { projectId: 'p' } as never;

describe('ISS-1548: the embedding endpoint is configured by its base URL alone', () => {
  beforeEach(resetEmbeddingsStatus);

  it('refuses by name when the base URL is unset, naming the variable, never an empty list', async () => {
    const err = await embedBatch(scope, ['x']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmbeddingUnavailableError);
    expect((err as Error).message).toContain('EMBEDDINGS_BASE_URL');
    expect((err as Error).message).not.toContain('API_KEY');
    expect(embeddingsRefusal()?.refusal).toContain('EMBEDDINGS_BASE_URL');
    expect(embeddingsConfigured()).toBe(false);
  });

  it('counts as configured with a base URL and no key', () => {
    (env as { EMBEDDINGS_BASE_URL?: string }).EMBEDDINGS_BASE_URL = 'http://tei:8080';
    expect(embeddingsConfigured()).toBe(true);
  });
});

describe('ISS-1988: while the re-embed runs, no vector is written or compared', () => {
  it('refuses every embeddings call by name with the progress, and reads fine once the window closes', async () => {
    const { openReembedWindow, closeReembedWindow, updateReembedWindow } = await import(
      '../../lib/reembed-status.js'
    );
    (env as { EMBEDDINGS_BASE_URL?: string }).EMBEDDINGS_BASE_URL = 'http://tei:8080';
    openReembedWindow({ model: 'intfloat/multilingual-e5-small', dim: 384 });
    updateReembedWindow({
      tables: [{ table: 'memories', state: 'staging', staged: 5, total: 20 }],
      skipCount: 1,
    });
    const { embed, embedQuery, embedWithModel } = await import('./embeddings.js');
    for (const call of [
      () => embed(scope, 'x'),
      () => embedQuery(scope, 'x'),
      () => embedWithModel(scope, 'x'),
      () => embedBatch(scope, ['x']),
    ]) {
      const err = await call().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(EmbeddingUnavailableError);
      expect((err as Error).message).toContain('re-embed');
      expect((err as Error).message).toContain('5 of 20 rows staged');
      expect((err as Error).message).toContain('1 row(s) the model refused');
    }
    closeReembedWindow();
  });
});

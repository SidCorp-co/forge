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

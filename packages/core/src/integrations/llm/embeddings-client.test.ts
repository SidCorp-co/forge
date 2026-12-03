import { beforeEach, describe, expect, it } from 'vitest';
import {
  embeddingsRefusal,
  embeddingsUnavailableText,
  resetEmbeddingsStatus,
} from '../../lib/embeddings-status.js';
import { EmbeddingsClient, EmbeddingUnavailableError } from './embeddings-client.js';

const gateway = (status: number, body: unknown): typeof fetch =>
  (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;

const client = (fetchFn: typeof fetch) =>
  new EmbeddingsClient(
    {
      baseUrl: 'https://gw.test/v1',
      apiKey: 'k',
      model: 'gm/gemini-embedding-001',
      timeoutMs: 1000,
    },
    fetchFn,
  );

describe('ISS-1548: a model the gateway refuses is named', () => {
  beforeEach(resetEmbeddingsStatus);

  it('throws EmbeddingUnavailableError naming the model and the refusal, and records it', async () => {
    const refused = client(gateway(400, { error: { message: 'no_credentials' } }));
    const err = await refused.embed('hello').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmbeddingUnavailableError);
    expect((err as Error).message).toContain('gm/gemini-embedding-001');
    expect((err as Error).message).toContain('no_credentials');
    expect(embeddingsRefusal()?.model).toBe('gm/gemini-embedding-001');
    expect(embeddingsUnavailableText()).toContain('no_credentials');
    expect(embeddingsUnavailableText()).toContain('not proof nothing is held');
  });

  it('clears the refusal once a call answers', async () => {
    await client(gateway(401, { error: 'no_credentials' }))
      .embed('x')
      .catch(() => undefined);
    expect(embeddingsRefusal()).not.toBeNull();
    const ok = client(
      gateway(200, {
        data: [{ embedding: [0.1, 0.2], index: 0 }],
        usage: { prompt_tokens: 1, total_tokens: 1 },
        model: 'm',
        object: 'list',
      }),
    );
    await ok.embed('x');
    expect(embeddingsRefusal()).toBeNull();
  });
});

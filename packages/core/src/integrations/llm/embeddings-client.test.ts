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

describe('ISS-1548: a self-hosted OpenAI-compatible endpoint, no key', () => {
  beforeEach(resetEmbeddingsStatus);

  const answer = (seen: { auth: string | null }[]): typeof fetch =>
    (async (_url: unknown, init?: RequestInit) => {
      seen.push({ auth: new Headers(init?.headers).get('authorization') });
      return new Response(
        JSON.stringify({
          data: [{ embedding: [0.1, 0.2, 0.3], index: 0 }],
          usage: { prompt_tokens: 1, total_tokens: 1 },
          model: 'm',
          object: 'list',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

  it('embeds with no key configured and sends no Authorization header', async () => {
    const seen: { auth: string | null }[] = [];
    const c = new EmbeddingsClient(
      { baseUrl: 'http://tei:8080', model: 'intfloat/multilingual-e5-small', timeoutMs: 1000 },
      answer(seen),
    );
    expect(await c.embed('xin chao')).toHaveLength(3);
    expect(seen[0]?.auth).toBeNull();
  });

  it('an unreachable endpoint is EmbeddingUnavailableError naming the model and the cause, never an empty result', async () => {
    const down = (async () => {
      throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
    }) as unknown as typeof fetch;
    const c = new EmbeddingsClient(
      { baseUrl: 'http://tei:8080', model: 'intfloat/multilingual-e5-small', timeoutMs: 1000 },
      down,
    );
    const err = await c.embed('x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmbeddingUnavailableError);
    expect((err as Error).message).toContain('unavailable');
    expect(embeddingsRefusal()?.model).toBe('intfloat/multilingual-e5-small');
  });
});

describe('ISS-1988: an input the model refuses for its own text is not the model refused', () => {
  beforeEach(resetEmbeddingsStatus);

  it('names the 413 as a refused input, flags it for a caller holding many, and leaves health alone', async () => {
    const err = await client(
      gateway(413, { error: 'Input validation error: `inputs` must have less than 512 tokens' }),
    )
      .embed('x')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmbeddingUnavailableError);
    expect(err).toMatchObject({ inputRefused: true, status: 413 });
    expect((err as Error).message).toContain('512 tokens');
    expect(embeddingsRefusal()).toBeNull();
  });

  it('still reads a 401 from the gateway as the model refused, never as a refused input', async () => {
    const err = await client(gateway(401, { error: 'no_credentials' }))
      .embed('x')
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ inputRefused: false });
    expect(embeddingsRefusal()).not.toBeNull();
  });
});

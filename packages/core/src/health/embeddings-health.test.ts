import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/env.js', () => ({ env: { EMBEDDINGS_MODEL: 'intfloat/multilingual-e5-small' } }));
vi.mock('../db/client.js', () => ({ db: { execute: vi.fn() } }));
vi.mock('../jobs/index.js', () => ({ countInFlightByRunner: vi.fn() }));
vi.mock('../queue/boss.js', () => ({ isBossStarted: () => true }));
vi.mock('../lib/ws-listening.js', () => ({ isWsListening: () => true }));

const { env } = await import('../lib/env.js');
const { readEmbeddingsHealth } = await import('./service.js');
const { recordEmbeddingsRefusal, resetEmbeddingsStatus } = await import(
  '../lib/embeddings-status.js'
);

describe('ISS-1548: health names a refused embeddings model', () => {
  beforeEach(resetEmbeddingsStatus);

  it('reads unavailable with the model and the refusal once a call was refused', () => {
    recordEmbeddingsRefusal('gm/gemini-embedding-001', 'embeddings 400: no_credentials');
    expect(readEmbeddingsHealth()).toMatchObject({
      status: 'unavailable',
      model: 'gm/gemini-embedding-001',
      refusal: 'embeddings 400: no_credentials',
    });
  });

  it('reads no refusal after the last call answered', () => {
    recordEmbeddingsRefusal('m', 'x');
    resetEmbeddingsStatus();
    expect(readEmbeddingsHealth().status).not.toBe('unavailable');
  });
});

describe('ISS-1548: health reads a keyless self-hosted endpoint as configured', () => {
  it('is ok with a base URL and no key', () => {
    const e = env as { EMBEDDINGS_BASE_URL?: string; EMBEDDINGS_API_KEY?: string };
    e.EMBEDDINGS_BASE_URL = 'http://tei:8080';
    delete e.EMBEDDINGS_API_KEY;
    expect(readEmbeddingsHealth().status).toBe('ok');
    delete e.EMBEDDINGS_BASE_URL;
    expect(readEmbeddingsHealth().status).toBe('not_configured');
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/client.js', () => ({ db: { execute: vi.fn() } }));
vi.mock('../jobs/index.js', () => ({ countInFlightByRunner: vi.fn() }));
vi.mock('../queue/boss.js', () => ({ isBossStarted: () => true }));
vi.mock('../lib/ws-listening.js', () => ({ isWsListening: () => true }));

const { readEmbeddingsHealth } = await import('./service.js');
const { recordEmbeddingsRefusal, resetEmbeddingsStatus } = await import(
  '../integrations/llm/embeddings-status.js'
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

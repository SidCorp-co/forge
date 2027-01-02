import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/env.js', () => ({ env: { EMBEDDINGS_MODEL: 'intfloat/multilingual-e5-small' } }));
vi.mock('../db/client.js', () => ({ db: { execute: vi.fn() } }));
vi.mock('../jobs/index.js', () => ({ countInFlightByRunner: vi.fn() }));
vi.mock('../queue/boss.js', () => ({ isBossStarted: () => true }));
vi.mock('../lib/ws-listening.js', () => ({ isWsListening: () => true }));
// ISS-2290: health reads the recall check through find's face, whose barrel reaches the outbox queues
vi.mock('../find/index.js', () => ({ recallCheckStatus: () => null }));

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

describe('ISS-1988: health does not read ok while the re-embed runs', () => {
  it('reads reembedding with its progress and the rows it skipped, by table, id and reason', async () => {
    const { openReembedWindow, closeReembedWindow, updateReembedWindow } = await import(
      '../lib/reembed-status.js'
    );
    const e = env as { EMBEDDINGS_BASE_URL?: string };
    e.EMBEDDINGS_BASE_URL = 'http://tei:8080';
    openReembedWindow({ model: 'intfloat/multilingual-e5-small', dim: 384 });
    updateReembedWindow({
      state: 'blocked',
      tables: [{ table: 'memories', state: 'blocked_by_skips', staged: 9, total: 10 }],
      skips: [{ table: 'memories', id: 'row-1', reason: '413: input over 512 tokens' }],
      skipCount: 1,
    });
    const health = readEmbeddingsHealth();
    expect(health.status).toBe('reembedding');
    expect(health.reembed?.skips).toEqual([
      { table: 'memories', id: 'row-1', reason: '413: input over 512 tokens' },
    ]);
    closeReembedWindow();
    expect(readEmbeddingsHealth().status).toBe('ok');
  });
});

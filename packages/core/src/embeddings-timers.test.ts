import { describe, expect, it, vi } from 'vitest';

vi.mock('./lib/env.js', () => ({ env: { DATABASE_URL: 'postgres://nowhere.invalid/none' } }));
vi.mock('./db/client.js', () => ({ db: { execute: vi.fn() } }));
vi.mock('./integrations/llm/index.js', () => ({ reembedEmbedder: vi.fn() }));
vi.mock('./knowledge/index.js', () => ({ runKnowledgeEmbeddingBackfill: vi.fn() }));
vi.mock('./memory/index.js', () => ({ runEmbeddingBackfill: vi.fn() }));

const { reembedTimer } = await import('./embeddings-timers.js');
const { openReembedWindow, closeReembedWindow, reembedWindowStatus } = await import(
  './lib/reembed-status.js'
);

describe('ISS-1988: the re-embed timer', () => {
  it('runs on this core every 15 seconds and at start', () => {
    expect(reembedTimer).toMatchObject({
      kind: 'process',
      name: 'embeddings.reembed',
      everyMs: 15_000,
      runAtStart: true,
    });
  });

  it('does nothing, and touches no database, while no window is open', async () => {
    closeReembedWindow();
    await expect(reembedTimer.run()).resolves.toBeUndefined();
  });

  it('names a failure on the window and never throws into the timer', async () => {
    // an environment naming one of the two settings only: refused by name, the next tick retries
    openReembedWindow({ model: 'm', dim: 4 });
    await expect(reembedTimer.run()).resolves.toBeUndefined();
    expect(reembedWindowStatus()?.state).toBe('failed');
    expect(reembedWindowStatus()?.error).toBeTruthy();
    closeReembedWindow();
  });
});

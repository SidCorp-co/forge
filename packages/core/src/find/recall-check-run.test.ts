// @direct-test-of packages/core/src/find/recall-corpus.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const held = vi.hoisted(() => ({ rows: [] as Array<{ id: string; ownerId: string | null }> }));

vi.mock('../db/client.js', () => ({
  db: { select: () => ({ from: () => ({ where: async () => held.rows }) }) },
}));
vi.mock('../lib/logger.js', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../lib/reembed-status.js', () => ({ reembedWindowOpen: () => false }));
vi.mock('./recall-filter.js', () => ({
  recallThroughFind: vi.fn(async ({ query }: { query: string }) => ({
    knowledge:
      query.includes('zebra') || query.includes('asdf') ? [] : [{ slug: 'workspace-hygiene' }],
  })),
}));
vi.mock('./memory-filter.js', () => ({
  memoryThroughFind: vi.fn(async ({ query }: { query: string }) => ({
    hits:
      query.includes('zebra') || query.includes('asdf')
        ? []
        : [{ id: '83de78c8-228b-4489-af37-6dae4423075e' }],
  })),
}));

const { scheduleRecallCheck, recallCorpusOf } = await import('./recall-check-run.js');
const {
  corpusFaults,
  recallCheckStatus,
  recallCorpusSchema,
  recordRecallVerdict,
  REQUIRED_NONSENSE,
} = await import('./recall-check.js');
const { SHIPPED_RECALL_CORPUS } = await import('./recall-corpus.js');

describe('the recall corpus core ships (ISS-2290 c6 c7)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    recordRecallVerdict(null as never);
    held.rows = [{ id: 'p-forge', ownerId: 'u-owner' }];
  });
  afterEach(() => vi.useRealTimers());

  it('is a valid corpus: five paraphrases a store, none sharing a word, both nonsense queries', () => {
    expect(recallCorpusSchema.safeParse(SHIPPED_RECALL_CORPUS).success).toBe(true);
    expect(corpusFaults(SHIPPED_RECALL_CORPUS)).toEqual([]);
    for (const q of REQUIRED_NONSENSE) expect(SHIPPED_RECALL_CORPUS.nonsense).toContain(q);
  });

  it('is what a boot measures when no corpus is configured, and overridden when one is', () => {
    expect(recallCorpusOf(undefined)).toBe(SHIPPED_RECALL_CORPUS);
    const own = { ...SHIPPED_RECALL_CORPUS, projectSlug: 'other' };
    expect(recallCorpusOf(JSON.stringify(own))).toMatchObject({ projectSlug: 'other' });
  });

  it('runs on a boot with nothing configured, so health reads a verdict, never null', async () => {
    scheduleRecallCheck(undefined);
    expect(recallCheckStatus()).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(recallCheckStatus()).toEqual({ check: 'embedding-recall', ok: true, failures: [] });
  });

  it('names an environment that holds no project of the corpus, never reads it as passed', async () => {
    held.rows = [];
    scheduleRecallCheck(undefined);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(recallCheckStatus()).toEqual({
      check: 'embedding-recall',
      ok: false,
      failures: ['could not run: this environment holds no project forge'],
    });
  });
});

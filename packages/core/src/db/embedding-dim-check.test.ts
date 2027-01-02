import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./reembed-vectors.js', () => ({
  storedEmbeddingDims: vi.fn(async () => {
    throw new Error('connection refused');
  }),
}));

const { embeddingDimVerdict, latestSnapshotDims, runEmbeddingDimCheck, embeddingDimStatus } =
  await import('./embedding-dim-check.js');
const { MEMORY_EMBEDDING_DIM } = await import('./schema-types.js');

const both = (n: number) => ({ memories: n, knowledge_entries: n });
const dims = (model: number, declared: number, snapshot: number, live: number) => ({
  model,
  declared,
  snapshot: { file: 'drizzle/migrations/meta/0400_snapshot.json', dims: both(snapshot) },
  live: both(live),
});

describe('embedding-dim: the model, the two declarations and the live columns agree (ISS-2002)', () => {
  it('passes when all four say the same size (happy)', () => {
    expect(embeddingDimVerdict(dims(1024, 1024, 1024, 1024))).toEqual({
      check: 'embedding-dim',
      ok: true,
      model: 1024,
      mismatches: [],
    });
  });

  it('fails at 384 live with both declarations at 1536, though search would work (c5)', () => {
    const v = embeddingDimVerdict(dims(384, 1536, 1536, 384));
    expect(v.ok).toBe(false);
    expect(v.mismatches).toHaveLength(3);
    expect(v.mismatches.join('\n')).toContain('MEMORY_EMBEDDING_DIM (db/schema-types.ts) is 1536');
    expect(v.mismatches.join('\n')).toContain('memories.embedding in drizzle/migrations/meta/0400');
    expect(v.mismatches.join('\n')).toContain('knowledge_entries.embedding in drizzle/migrations');
    expect(v.mismatches.join('\n')).not.toContain('live');
  });

  it('still fails with only one declaration moved to 384, and passes with both (c5)', () => {
    expect(embeddingDimVerdict(dims(384, 384, 1536, 384)).mismatches).toHaveLength(2);
    expect(embeddingDimVerdict(dims(384, 1536, 384, 384)).mismatches).toEqual([
      expect.stringContaining('MEMORY_EMBEDDING_DIM'),
    ]);
    expect(embeddingDimVerdict(dims(384, 384, 384, 384)).ok).toBe(true);
  });

  it('names each live column behind the model, and an absent one as absent (boundary)', () => {
    const v = embeddingDimVerdict({
      ...dims(1024, 1024, 1024, 1024),
      live: { memories: 1536, knowledge_entries: null },
    });
    expect(v.mismatches).toEqual([
      expect.stringContaining('the live memories.embedding column is 1536'),
      expect.stringContaining('the live knowledge_entries.embedding column is absent'),
    ]);
  });

  it('reads the highest-numbered snapshot, and the shipped one agrees with the constant', () => {
    const dir = mkdtempSync(join(tmpdir(), 'embedding-dim-'));
    mkdirSync(join(dir, 'meta'));
    const snap = (n: number) => ({
      tables: {
        'public.memories': { columns: { embedding: { type: `vector(${n})` } } },
        'public.knowledge_entries': { columns: { embedding: { type: `vector(${n})` } } },
      },
    });
    writeFileSync(join(dir, 'meta', '0009_snapshot.json'), JSON.stringify(snap(1536)));
    writeFileSync(join(dir, 'meta', '0010_snapshot.json'), JSON.stringify(snap(384)));
    expect(latestSnapshotDims(dir)).toEqual({
      file: 'drizzle/migrations/meta/0010_snapshot.json',
      dims: both(384),
    });
    expect(latestSnapshotDims().dims).toEqual(both(MEMORY_EMBEDDING_DIM));
  });

  it('a check that could not read the live columns fails, never passes (extreme)', async () => {
    const v = await runEmbeddingDimCheck(1024);
    expect(v.ok).toBe(false);
    expect(v.mismatches[0]).toContain('could not run: connection refused');
    expect(embeddingDimStatus()).toBe(v);
  });
});

/**
 * ISS-1988, against real Postgres, on the cosines forge-dev's own rows have under
 * `intfloat/multilingual-e5-small` (`forge-dev-search-corpus.json`): distinct curated memories sit
 * 0.85 to 0.87 apart, so a near-duplicate threshold of 0.85 read them as one subject, folded them to
 * their newest entry, and a newest entry withheld for re-check took the whole group with it: a
 * paraphrase of an in-service row found nothing. The threshold is the model's own, and a withheld
 * entry never stands for a subject.
 *
 * Three real rows: 00a8469a (porting rule, in service), a0ca47ef (newest, flagged stale), 1897c3de.
 * Their pairwise cosines and the cosines of the judge's paraphrase of 00a8469a are the measured ones;
 * the vectors are built from them by Cholesky, so every cosine below is exact.
 *
 * @direct-test-of packages/core/src/memory/one-per-subject.ts
 * @direct-test-of packages/core/src/memory/search-service.ts
 * @direct-test-of packages/core/src/lib/duplicate-thresholds.ts
 */

import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { runMemorySearch } from '../../src/memory/search-service.js';
import { openCuratedMemoryWorld, w } from '../helpers/curated-memory-world.js';

vi.hoisted(() => {
  process.env.EMBEDDINGS_MODEL = 'intfloat/multilingual-e5-small';
});

openCuratedMemoryWorld();

// order: a0ca47ef, 1897c3de, 00a8469a, paraphrase "ported rows need shipping evidence with origin"
const GRAM = [
  [1, 0.848, 0.87, 0.812],
  [0.848, 1, 0.869, 0.807],
  [0.87, 0.869, 1, 0.863],
  [0.812, 0.807, 0.863, 1],
];

/** Vectors, in the first dims of a 1536-dim column, whose pairwise cosines are `gram`. */
function vectorsOf(gram: number[][], dim: number): number[][] {
  const n = gram.length;
  const l = gram.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = (gram[i] as number[])[j] as number;
      for (let k = 0; k < j; k++)
        s -= ((l[i] as number[])[k] as number) * ((l[j] as number[])[k] as number);
      (l[i] as number[])[j] = i === j ? Math.sqrt(s) : s / ((l[j] as number[])[j] as number);
    }
  }
  return l.map((row) => [...row, ...new Array<number>(dim - n).fill(0)]);
}

const reader = 'own-project' as never;

let dimOf = 384;

describe('curated memories under e5 are distinct subjects', () => {
  const ids: Record<string, string> = {};
  let paraphrase: number[] = [];

  beforeAll(async () => {
    const [{ dim } = { dim: 384 }] = (await db.execute(
      sql`SELECT atttypmod AS dim FROM pg_attribute WHERE attrelid = 'memories'::regclass AND attname = 'embedding'`,
    )) as unknown as { dim: number }[];
    dimOf = Number(dim);
    const vs = vectorsOf(GRAM, dimOf);
    paraphrase = vs[3] as number[];
    const rows = [
      ['a0ca47ef', 'landing a direct-mode workflow', '2026-12-20T15:36:27Z', true],
      ['1897c3de', 'answer actions taking an existing resource id', '2026-12-20T09:48:17Z', false],
      ['00a8469a', 'porting dev outcomes to beta needs provenance', '2026-11-27T03:00:41Z', false],
    ] as const;
    for (const [i, [ref, text, at, stale]] of rows.entries()) {
      const metadata = stale ? { staleSince: '2026-12-20T16:00:00Z' } : {};
      const [row] = (await db.execute(sql`
        INSERT INTO memories (project_id, source, source_ref, text_content, embedding, metadata, updated_at)
        VALUES (${w.projectId}, 'knowledge', ${ref}, ${text}, ${`[${(vs[i] as number[]).join(',')}]`}::vector,
                ${JSON.stringify(metadata)}::jsonb, ${at}::timestamptz)
        RETURNING id`)) as unknown as { id: string }[];
      ids[ref] = (row as { id: string }).id;
    }
  });

  it('answers a paraphrase of an in-service row with that row, though a newer neighbour is withheld', async () => {
    const out = await runMemorySearch({
      projectId: w.projectId,
      query: 'ported rows need shipping evidence with origin',
      topK: 5,
      strategy: 'semantic',
      queryVec: paraphrase,
      sourceFilter: ['knowledge'],
      reader,
    });
    expect(out.hits[0]?.sourceRef).toBe('00a8469a');
    expect(out.hits.map((h) => h.sourceRef).sort()).toEqual(['00a8469a', '1897c3de']);
    expect(out.withheldForRecheck).toBe(1);
    expect(out.duplicatesFolded).toBeUndefined();
  });

  it('answers the in-service copy of a subject whose newest copy is withheld, never the group as withheld', async () => {
    // a real duplicate sits at 0.894 to 0.978 from its root: 0.95 here
    const [x, y, q] = vectorsOf(
      [
        [1, 0.95, 0.9],
        [0.95, 1, 0.92],
        [0.9, 0.92, 1],
      ],
      dimOf,
    );
    const put = async (ref: string, v: number[], at: string, flagged: boolean) => {
      const metadata = flagged ? { staleSince: '2026-12-20T16:00:00Z' } : {};
      await db.execute(sql`
        INSERT INTO memories (project_id, source, source_ref, text_content, embedding, metadata, updated_at)
        VALUES (${w.projectId}, 'note', ${ref}, ${ref}, ${`[${v.join(',')}]`}::vector,
                ${JSON.stringify(metadata)}::jsonb, ${at}::timestamptz)`);
    };
    await put('newer-flagged', x as number[], '2026-12-20T15:00:00Z', true);
    await put('older-in-service', y as number[], '2026-12-01T15:00:00Z', false);
    const out = await runMemorySearch({
      projectId: w.projectId,
      query: 'the one subject',
      topK: 5,
      strategy: 'semantic',
      queryVec: q as number[],
      sourceFilter: ['note'],
      reader,
    });
    expect(out.hits.map((h) => h.sourceRef)).toEqual(['older-in-service']);
    expect(out.withheldForRecheck).toBe(1);
  });
});

/**
 * ISS-2363 (FB-1776), against real Postgres under `BAAI/bge-m3`: a memory write with a new sourceRef
 * and no `updates` landed on a different subject at a cosine of 0.75 and replaced its text, so two
 * related-but-distinct facts became one overwrite. A write replaces another entry only where `updates`
 * names it or its text is near-identical; a near entry of another subject is a warning beside a new
 * entry. A dry run answers where a write would land without writing, and the replaced text is read on
 * the entry itself.
 *
 * The vectors are built by hand so every cosine is exact: the field pair at 0.76, a near-identical
 * rewrite at 0.97, a query matching both distinct entries at 0.85.
 *
 * @direct-test-of packages/core/src/memory/write-service.ts
 * @direct-test-of packages/core/src/memory/one-per-subject.ts
 * @direct-test-of packages/core/src/memory/get-service.ts
 * @direct-test-of packages/core/src/lib/duplicate-thresholds.ts
 */

import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { runMemorySearch } from '../../src/memory/search-service.js';
import { api, type Body } from '../helpers/api.js';
import { CURATED, openCuratedMemoryWorld, w, write } from '../helpers/curated-memory-world.js';

vi.hoisted(() => {
  process.env.EMBEDDINGS_MODEL = 'BAAI/bge-m3';
});

const vectors = vi.hoisted(() => new Map<string, number[]>());

vi.mock('../../src/integrations/llm/index.js', async (importOriginal) => {
  const of = (text: string): number[] => {
    const v = vectors.get(text);
    if (!v) throw new Error(`no planted vector for "${text}"`);
    return v;
  };
  return {
    ...(await importOriginal<object>()),
    embed: async (_s: unknown, text: string) => of(text),
    embedQuery: async (_s: unknown, text: string) => of(text),
    embedBatch: async (_s: unknown, texts: string[]) => texts.map(of),
  };
});

openCuratedMemoryWorld();

const RELAY = 'A release by hand goes through the relay box, never a direct push to main';
const BRAND = 'A brand is created from the runner with its own checkout credential';
const RELAY_AGAIN = 'A release by hand goes through the relay box and never a direct push to main';
const QUERY = 'how releases and brands are done from the box';
const LEGACY = 'A brand is created from the runner with its checkout credential';

/** `n` unit vectors in the first dims of a `dim`-wide column whose pairwise cosines are `gram`. */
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

let legacyVector = '';

beforeAll(async () => {
  const [{ dim } = { dim: 1536 }] = (await db.execute(
    sql`SELECT atttypmod AS dim FROM pg_attribute WHERE attrelid = 'memories'::regclass AND attname = 'embedding'`,
  )) as unknown as { dim: number }[];
  // order: RELAY, BRAND, QUERY, RELAY_AGAIN, LEGACY
  const [relay, brand, query, again, legacy] = vectorsOf(
    [
      [1, 0.76, 0.85, 0.97, 0.75],
      [0.76, 1, 0.85, 0.75, 0.97],
      [0.85, 0.85, 1, 0.83, 0.83],
      [0.97, 0.75, 0.83, 1, 0.73],
      [0.75, 0.97, 0.83, 0.73, 1],
    ],
    Number(dim),
  ) as number[][];
  vectors.set(RELAY, relay as number[]);
  vectors.set(BRAND, brand as number[]);
  vectors.set(QUERY, query as number[]);
  vectors.set(RELAY_AGAIN, again as number[]);
  legacyVector = `[${(legacy as number[]).join(',')}]`;
});

const entryRefs = async (): Promise<string[]> => {
  const rows = (await db.execute(
    sql`SELECT source_ref FROM memories WHERE project_id = ${w.projectId} ORDER BY source_ref`,
  )) as unknown as { source_ref: string }[];
  return rows.map((r) => r.source_ref);
};

const revisionsOf = async (memoryId: string): Promise<number> => {
  const [row] = (await db.execute(
    sql`SELECT count(*)::int AS n FROM memory_revisions WHERE memory_id = ${memoryId}::uuid`,
  )) as unknown as { n: number }[];
  return Number(row?.n ?? 0);
};

describe('ISS-2363: a near entry of another subject is a warning, never a replacement', () => {
  let relayId = '';
  let brandId = '';

  it('c2: a dry run answers that a near entry of another subject would get a new entry beside it, and writes nothing', async () => {
    const first = await write({ source: 'note', sourceRef: 'release-by-hand-via-relay', textContent: RELAY, ...CURATED });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    relayId = first.body.id as string;

    const dry = await write({
      source: 'note',
      sourceRef: 'create-brand-from-runner',
      textContent: BRAND,
      dryRun: true,
      ...CURATED,
    });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect(dry.body).toMatchObject({ dryRun: true, lands: 'new', entry: null });
    expect((dry.body.warnings as Body[]).map((x) => x.code)).toContain('NEAR_ENTRY');
    expect(await entryRefs()).toEqual(['release-by-hand-via-relay']);
  });

  it('c1: writes the new sourceRef as a second entry, warning about the near one by id and sourceRef', async () => {
    const res = await write({
      source: 'note',
      sourceRef: 'create-brand-from-runner',
      textContent: BRAND,
      ...CURATED,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    brandId = res.body.id as string;
    expect(brandId).not.toBe(relayId);
    expect(res.body.landedOn).toBeUndefined();
    expect(res.body.replaced).toBeUndefined();
    const near = (res.body.warnings as Body[]).find((x) => x.code === 'NEAR_ENTRY');
    expect(near?.path).toBe('/updates');
    expect(near?.detail).toContain('release-by-hand-via-relay');
    expect(near?.detail).toContain(relayId);
    expect(await entryRefs()).toEqual(['create-brand-from-runner', 'release-by-hand-via-relay']);
    expect(await revisionsOf(relayId)).toBe(0);
  });

  it('c2: a dry run answers the entry a near-identical text, or one `updates` names, would replace, and writes nothing', async () => {
    const identical = await write({
      source: 'note',
      sourceRef: 'relay-again',
      textContent: RELAY_AGAIN,
      dryRun: true,
      ...CURATED,
    });
    expect(identical.status, JSON.stringify(identical.body)).toBe(200);
    expect(identical.body).toMatchObject({
      dryRun: true,
      lands: 'replace',
      entry: { id: relayId, sourceRef: 'release-by-hand-via-relay' },
    });
    const named = await write({
      source: 'note',
      sourceRef: 'whatever',
      textContent: BRAND,
      updates: 'release-by-hand-via-relay',
      dryRun: true,
      ...CURATED,
    });
    expect(named.body).toMatchObject({ lands: 'replace', entry: { id: relayId } });
    expect(await entryRefs()).toEqual(['create-brand-from-runner', 'release-by-hand-via-relay']);
    expect(await revisionsOf(relayId)).toBe(0);
  });

  it('c3: a near-identical write replaces the entry, and the entry read by its id answers the earlier text as a revision', async () => {
    const res = await write({
      source: 'note',
      sourceRef: 'relay-again',
      textContent: RELAY_AGAIN,
      ...CURATED,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.id).toBe(relayId);
    expect(res.body.landedOn).toMatchObject({ sourceRef: 'release-by-hand-via-relay' });
    const read = await api(w.token, 'GET', `/api/memory/${relayId}?projectId=${w.projectId}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.textContent).toBe(RELAY_AGAIN);
    expect((read.body.revisions as Body[]).map((r) => r.text)).toEqual([RELAY]);
    expect(read.body.revisionCount).toBe(1);
  });

  it('c4: a search matching both distinct entries answers both; two near-identical entries are answered once', async () => {
    const search = () =>
      runMemorySearch({
        projectId: w.projectId,
        query: QUERY,
        topK: 5,
        strategy: 'semantic',
        queryVec: vectors.get(QUERY) as number[],
        sourceFilter: ['note'],
        reader: 'own-project' as never,
      });
    const both = await search();
    expect(both.hits.map((h) => h.id).sort()).toEqual([brandId, relayId].sort());
    expect(both.hits.every((h) => !(h as { duplicates?: string[] }).duplicates)).toBe(true);

    // a second entry holding the brand text near-identically, as written before a write joined them
    const [legacy] = (await db.execute(sql`
      INSERT INTO memories (project_id, source, source_ref, text_content, metadata, embedding, embedded_at, created_at, updated_at)
      VALUES (${w.projectId}, 'note', 'create-brand-legacy', ${LEGACY}, '{}'::jsonb, ${legacyVector}::vector, now(),
              now() + interval '1 minute', now() + interval '1 minute')
      RETURNING id::text AS id`)) as unknown as { id: string }[];
    const folded = await search();
    const ids = folded.hits.map((h) => h.id);
    expect(ids).toContain(relayId);
    expect(ids.filter((id) => id === brandId || id === legacy?.id)).toHaveLength(1);
    expect(folded.duplicatesFolded).toBe(1);
  });
});

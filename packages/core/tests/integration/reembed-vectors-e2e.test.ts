/**
 * ISS-1548 / ISS-1988: the re-embed of stored vectors at a new model's dimension, on a database
 * migrated whole and of its own (the job alters column types, so the shared test database is never
 * its subject). A refused model stops a slice by name; a row the model refuses for its own text is
 * skipped by name and holds the swap until it is edited or accepted; every live column stays as it
 * was until the swap.
 */

import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acceptedSkipsOf,
  columnDim,
  reembedSession,
  reembedSlice,
  reembedTargetOf,
} from '../../src/db/reembed-vectors.js';
import { journal, migrateThrough } from '../helpers/migrations.js';

const admin = process.env.TEST_PG_ADMIN_URL;
const name = `reembed_${randomBytes(5).toString('hex')}`;
const urlOf = () => {
  const u = new URL(admin as string);
  u.pathname = `/${name}`;
  return u.toString();
};
let sql: postgres.Sql;

const vec = (dim: number, at: number) =>
  `[${Array.from({ length: dim }, (_, i) => (i === at ? 1 : 0)).join(',')}]`;
const PROJECT = '00000000-0000-0000-0000-0000000000aa';
const BAD = '00000000-0000-0000-0000-0000000000bb';

/** A stand-in model: eight dimensions, the first one the text's length. */
const model8 = async (texts: string[]) => texts.map((t) => [t.length, 0, 0, 0, 0, 0, 0, 1]);

beforeAll(async () => {
  const a = postgres(admin as string, { max: 1, onnotice: () => {} });
  await a.unsafe(`CREATE DATABASE "${name}"`);
  await a.end({ timeout: 5 });
  const last = journal().entries.at(-1);
  await migrateThrough(urlOf(), (last as { tag: string }).tag);
  sql = postgres(urlOf(), { max: 1, onnotice: () => {} });
  // rows here name no project: the foreign keys are not the subject
  await sql.unsafe('SET session_replication_role = replica');
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  const a = postgres(admin as string, { max: 1, onnotice: () => {} });
  await a.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await a.end({ timeout: 5 });
});

beforeEach(async () => {
  // back to the shipped width, whatever the last test swapped
  for (const table of ['memories', 'knowledge_entries', 'item_embeddings']) {
    await sql.unsafe(
      `ALTER TABLE ${table} DROP COLUMN IF EXISTS embedding_next, DROP COLUMN IF EXISTS embedding_next_at, DROP COLUMN IF EXISTS embedding_next_skip`,
    );
    if ((await columnDim(sql, table)) !== 1536) {
      await sql.unsafe(`DELETE FROM ${table}`);
      await sql.unsafe(`ALTER TABLE ${table} ALTER COLUMN embedding TYPE vector(1536)`);
    }
  }
  await sql.unsafe('DELETE FROM memories');
  await sql.unsafe('DELETE FROM knowledge_entries');
  await sql.unsafe(
    `INSERT INTO memories (project_id, source, source_ref, text_content, embedding)
     VALUES ('${PROJECT}', 'note', 'a', 'hello', '${vec(1536, 3)}'),
            ('${PROJECT}', 'note', 'b', 'a longer note', '${vec(1536, 4)}')`,
  );
  await sql.unsafe(
    `INSERT INTO knowledge_entries (project_id, kind, slug, title, body, embedding)
     VALUES ('${PROJECT}', 'rule', 'r1', 'T', 'B', '${vec(1536, 5)}')`,
  );
});

const target = { model: 'cx/embed-test', dim: 8 };

describe('ISS-1548: the re-embed is configured, or it does nothing', () => {
  it('reads nothing as no target, and one of the two values as a refusal by name', () => {
    expect(reembedTargetOf({})).toBeNull();
    expect(() => reembedTargetOf({ EMBEDDINGS_REEMBED_MODEL: 'm' })).toThrow(
      /EMBEDDINGS_REEMBED_DIM is not set/,
    );
    expect(() => reembedTargetOf({ EMBEDDINGS_REEMBED_DIM: '8' })).toThrow(
      /EMBEDDINGS_REEMBED_MODEL is not set/,
    );
    expect(reembedTargetOf({ EMBEDDINGS_REEMBED_MODEL: 'm', EMBEDDINGS_REEMBED_DIM: '8' })).toEqual(
      {
        model: 'm',
        dim: 8,
      },
    );
  });
});

/** What an embedder throws for one input the model will not take (HTTP 413 from the model server). */
const refusedInput = () =>
  Object.assign(new Error('413: input over 512 tokens'), { inputRefused: true });

const poisoned = async (texts: string[]) => {
  if (texts.some((t) => t === 'POISON')) throw refusedInput();
  return model8(texts);
};

const insertPoison = () =>
  sql.unsafe(
    `INSERT INTO memories (id, project_id, source, source_ref, text_content, embedding)
     VALUES ('${BAD}', '${PROJECT}', 'note', 'c', 'POISON', '${vec(1536, 6)}')`,
  );

describe('ISS-1548: a slice stops by name and touches nothing live', () => {
  it('refuses a model the gateway refuses, before any column changes', async () => {
    const refused = async () => {
      throw new Error('400 no_credentials');
    };
    await expect(reembedSlice(sql, target, refused)).rejects.toThrow(
      /REEMBED_MODEL_REFUSED|cx\/embed-test cannot be embedded with: .*no_credentials/,
    );
    expect(await columnDim(sql, 'memories')).toBe(1536);
  });

  it('stops, and skips nothing, where the model does not answer for a row', async () => {
    await insertPoison();
    const down = async (texts: string[]) => {
      if (texts.some((t) => t === 'POISON')) throw new Error('connection refused');
      return model8(texts);
    };
    await expect(reembedSlice(sql, target, down)).rejects.toThrow(/REEMBED_MODEL_UNAVAILABLE/);
    expect(await columnDim(sql, 'memories')).toBe(1536);
    const [skipped] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM memories WHERE embedding_next_skip IS NOT NULL`;
    expect(skipped?.n).toBe(0);
  });
});

describe('ISS-1988: a row the model refuses is skipped by name and holds the swap', () => {
  it('names table, id and reason, stages every other row, and leaves the live column alone', async () => {
    await insertPoison();
    const result = await reembedSlice(sql, target, poisoned);
    expect(result.done).toBe(false);
    expect(result.skipCount).toBe(1);
    expect(result.skips).toEqual([
      { table: 'memories', id: BAD, reason: expect.stringContaining('413') },
    ]);
    expect(result.tables.find((t) => t.table === 'memories')?.state).toBe('blocked_by_skips');
    // knowledge has no skip: it swapped on its own
    expect(await columnDim(sql, 'knowledge_entries')).toBe(8);
    expect(await columnDim(sql, 'memories')).toBe(1536);
    const [held] = await sql<{ live: number; staged: number }[]>`
      SELECT count(*) FILTER (WHERE embedding IS NOT NULL)::int AS live,
             count(*) FILTER (WHERE embedding_next IS NOT NULL)::int AS staged FROM memories`;
    expect(held).toEqual({ live: 3, staged: 2 });
    // a second slice (a restart) finds the same skip and still does not swap
    const again = await reembedSlice(sql, target, poisoned);
    expect(again.skipCount).toBe(1);
    expect(await columnDim(sql, 'memories')).toBe(1536);
  });

  it('swaps once the owner accepts the skip, the row going without a vector', async () => {
    await insertPoison();
    await reembedSlice(sql, target, poisoned);
    const accepted = acceptedSkipsOf({ EMBEDDINGS_REEMBED_ACCEPT_SKIPS: `memories:${BAD}` });
    const result = await reembedSlice(sql, target, poisoned, { accepted });
    expect(result.done).toBe(true);
    expect(await columnDim(sql, 'memories')).toBe(8);
    const [row] = await sql<{ has: boolean }[]>`
      SELECT embedding IS NOT NULL AS has FROM memories WHERE id = ${BAD}::uuid`;
    expect(row?.has).toBe(false);
  });

  it('swaps once the refused row is edited into text the model takes', async () => {
    await insertPoison();
    await reembedSlice(sql, target, poisoned);
    await sql`UPDATE memories SET text_content = 'short now', updated_at = now() WHERE id = ${BAD}::uuid`;
    const result = await reembedSlice(sql, target, poisoned);
    expect(result.done).toBe(true);
    const [row] = await sql<{ first: number }[]>`
      SELECT (embedding::real[])[1] AS first FROM memories WHERE id = ${BAD}::uuid`;
    expect(row?.first).toBe(9);
  });

  it('refuses an accepted-skip entry it cannot read, by name', () => {
    expect(() => acceptedSkipsOf({ EMBEDDINGS_REEMBED_ACCEPT_SKIPS: 'memories' })).toThrow(
      /EMBEDDINGS_REEMBED_ACCEPT_SKIPS entry "memories"/,
    );
  });
});

describe('ISS-1988: the job is resumable, in batches', () => {
  it('stages a bounded number of batches per slice and a new session continues where it stopped', async () => {
    await sql.unsafe(
      `INSERT INTO memories (project_id, source, source_ref, text_content, embedding)
       SELECT '${PROJECT}', 'note', 'bulk-' || g, 'row ' || g, '${vec(1536, 1)}'::vector
       FROM generate_series(1, 120) g`,
    );
    const first = await reembedSlice(sql, target, model8, { maxBatches: 1 });
    expect(first.done).toBe(false);
    expect(first.tables.find((t) => t.table === 'memories')).toMatchObject({
      state: 'staging',
      staged: 50,
      total: 122,
    });
    expect(await columnDim(sql, 'memories')).toBe(1536);
    // a restart: another session, nothing carried but the staging columns
    const restarted = reembedSession(urlOf());
    try {
      const rest = await reembedSlice(restarted, target, model8);
      expect(rest.done).toBe(true);
    } finally {
      await restarted.end({ timeout: 5 });
    }
    expect(await columnDim(sql, 'memories')).toBe(8);
  });
});

describe("ISS-1988: the job's session needs no shared memory segment", () => {
  it('sets max_parallel_workers_per_gather to 0 on its own session', async () => {
    const session = reembedSession(urlOf());
    try {
      const [setting] = await session<
        { v: string }[]
      >`SELECT current_setting('max_parallel_workers_per_gather') AS v`;
      expect(setting?.v).toBe('0');
      const [other] = await sql<
        { v: string }[]
      >`SELECT current_setting('max_parallel_workers_per_gather') AS v`;
      expect(other?.v).not.toBe('0');
    } finally {
      await session.end({ timeout: 5 });
    }
  });
});

describe('ISS-1548: the re-embed swaps every stored vector to the new dimension', () => {
  it('re-embeds memories and knowledge, resets item vectors, and leaves a second run nothing to do', async () => {
    const result = await reembedSlice(sql, target, model8);
    expect(result.done).toBe(true);
    expect(result.tables.map((t) => [t.table, t.state, t.staged])).toEqual([
      ['memories', 'swapped', 2],
      ['knowledge_entries', 'swapped', 1],
    ]);
    expect(await columnDim(sql, 'memories')).toBe(8);
    expect(await columnDim(sql, 'knowledge_entries')).toBe(8);
    expect(await columnDim(sql, 'item_embeddings')).toBe(8);
    const rows = await sql<{ source_ref: string; first: number }[]>`
      SELECT source_ref, (embedding::real[])[1] AS first FROM memories ORDER BY source_ref`;
    expect(rows.map((r) => [r.source_ref, r.first])).toEqual([
      ['a', 5],
      ['b', 13],
    ]);
    const again = await reembedSlice(sql, target, model8);
    expect(again.done).toBe(true);
    expect(again.tables.every((t) => t.state === 'already_at_target')).toBe(true);
  });
});

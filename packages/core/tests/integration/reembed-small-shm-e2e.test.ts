/**
 * @gate-input whole-tree
 *
 * ISS-1988 criterion 6: the re-embed swap needs no more than the Docker default 64 MB of shared
 * memory. The suite's own Postgres has a 1 GB /dev/shm, so it cannot show it: this file boots a
 * Postgres of its own at `--shm-size 64m`, plants a large table, takes 8 MB of /dev/shm the way
 * another statement of a shared database holds it (dev's did), and swaps the column's width.
 *
 * Red without the guard: the same `ALTER COLUMN ... TYPE` in a plain session rebuilds the vector
 * index with parallel workers and dies on "could not resize shared memory segment" (the ~64 MB
 * `maintenance_work_mem` segment does not fit the 56 MB left).
 */

import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { columnDim, reembedSession, reembedSlice } from '../../src/db/reembed-vectors.js';
import { journal, migrateThrough } from '../helpers/migrations.js';
import {
  type StartedPostgres,
  startPostgres,
  stopPostgres,
} from '../helpers/postgres-container.js';

const PROJECT = '00000000-0000-0000-0000-0000000000aa';
const ROWS = 60_000;
let pg: StartedPostgres | null = null;
let url = '';

const model8 = async (texts: string[]) => texts.map(() => [1, 0, 0, 0, 0, 0, 0, 0]);

beforeAll(async () => {
  pg = await startPostgres(60_000, { shmSize: '64m', nameSuffix: '-shm64' });
  const filler = spawnSync(
    'docker',
    ['exec', pg.name, 'dd', 'if=/dev/zero', 'of=/dev/shm/other-statements', 'bs=1M', 'count=8'],
    { encoding: 'utf8', cwd: tmpdir() },
  );
  if (filler.status !== 0) throw new Error(`could not take 8 MB of /dev/shm: ${filler.stderr}`);
  const admin = postgres(pg.adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe('CREATE DATABASE shm64');
  await admin.end({ timeout: 5 });
  const u = new URL(pg.adminUrl);
  u.pathname = '/shm64';
  url = u.toString();
  const last = journal().entries.at(-1);
  await migrateThrough(url, (last as { tag: string }).tag);
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe('SET session_replication_role = replica');
    // the width dev holds when the swap runs, set on the empty table so the plant stays cheap
    const dim = 384;
    await sql.unsafe(`ALTER TABLE memories ALTER COLUMN embedding TYPE vector(${dim})`);
    // 2000 distinct vectors, repeated to the planted size: the index build is what costs
    await sql.unsafe(`
      CREATE TEMP TABLE seed AS
      SELECT g AS n, ('[' || string_agg((random() - 0.5)::text, ',') || ']')::vector(${dim}) AS v
      FROM generate_series(1, 2000) g, generate_series(1, ${dim}) d GROUP BY g`);
    await sql.unsafe(`
      INSERT INTO memories (project_id, source, source_ref, text_content, embedding)
      SELECT '${PROJECT}', 'note', 'bulk-' || r || '-' || s.n, 'row ' || r || ' ' || s.n, s.v
      FROM seed s, generate_series(1, ${ROWS / 2000}) r`);
    // staged at the target width already: the swap is what this file is about
    await sql.unsafe('ALTER TABLE memories ADD COLUMN embedding_next vector(8)');
    await sql.unsafe('ALTER TABLE memories ADD COLUMN embedding_next_at timestamptz');
    await sql.unsafe('ALTER TABLE memories ADD COLUMN embedding_next_skip text');
    await sql.unsafe(
      "UPDATE memories SET embedding_next = '[1,0,0,0,0,0,0,0]', embedding_next_at = now() + interval '1 hour'",
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}, 240_000);

afterAll(() => {
  if (pg) stopPostgres(pg.name);
});

describe('ISS-1988: the swap of a large table fits Docker default 64 MB of shared memory', () => {
  it('the plant is real: a plain session rebuilding the index of the same table is refused for shared memory', async () => {
    const plain = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await expect(
        plain.begin(async (tx) => {
          await tx.unsafe(
            'ALTER TABLE memories ALTER COLUMN embedding TYPE vector(8) USING embedding_next',
          );
        }),
      ).rejects.toThrow(/could not resize shared memory segment/);
    } finally {
      await plain.end({ timeout: 5 });
    }
  }, 120_000);

  it("the job's own session swaps the column without a shared memory segment", async () => {
    const session = reembedSession(url);
    try {
      const done = await reembedSlice(session, { model: 'cx/embed-test', dim: 8 }, model8);
      const memories = done.tables.find((t) => t.table === 'memories');
      expect(memories?.state).toBe('swapped');
      expect(memories?.total).toBe(ROWS);
    } finally {
      await session.end({ timeout: 5 });
    }
    const check = postgres(url, { max: 1, onnotice: () => {} });
    try {
      expect(await columnDim(check, 'memories')).toBe(8);
      const [n] = await check<{ n: number }[]>`SELECT count(*)::int AS n FROM memories`;
      expect(n?.n).toBe(ROWS);
    } finally {
      await check.end({ timeout: 5 });
    }
  }, 240_000);
});

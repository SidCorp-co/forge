/**
 * ISS-1988: the re-embed as a background job of the serving core. A tick stages in batches, skips a
 * row the model refuses by name on health, never throws into the timer, and finishes by closing the
 * window; while it stands, the application's own writes keep working and its embeddings calls
 * refuse by name. Own database: the job alters column types.
 */

import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  REEMBED_STOP_AFTER,
  reembedTick,
  resetReembedJob,
  setReembedSessionOpener,
} from '../../src/db/reembed-job.js';
import { columnDim, reembedSession } from '../../src/db/reembed-vectors.js';
import { readEmbeddingsHealth } from '../../src/health/service.js';
import { EmbeddingUnavailableError, embedQuery } from '../../src/integrations/llm/index.js';
import { openReembedWindow, reembedWindowOpen } from '../../src/lib/reembed-status.js';
import { journal, migrateThrough } from '../helpers/migrations.js';

const admin = process.env.TEST_PG_ADMIN_URL;
const name = `reembedjob_${randomBytes(5).toString('hex')}`;
const urlOf = () => {
  const u = new URL(admin as string);
  u.pathname = `/${name}`;
  return u.toString();
};
let sql: postgres.Sql;
const PROJECT = '00000000-0000-0000-0000-0000000000aa';
const BAD = '00000000-0000-0000-0000-0000000000bb';
const vec = (dim: number, at: number) =>
  `[${Array.from({ length: dim }, (_, i) => (i === at ? 1 : 0)).join(',')}]`;
const target = { model: 'cx/embed-test', dim: 8 };
const environment = { EMBEDDINGS_REEMBED_MODEL: target.model, EMBEDDINGS_REEMBED_DIM: '8' };

const refusedInput = () => Object.assign(new Error('413: over 512 tokens'), { inputRefused: true });
const embedder = () => async (texts: string[]) => {
  if (texts.some((t) => t === 'POISON')) throw refusedInput();
  return texts.map((t) => [t.length, 0, 0, 0, 0, 0, 0, 1]);
};
const deps = (env: Record<string, string | undefined> = environment) => ({
  databaseUrl: urlOf(),
  environment: env,
  embedder,
});

beforeAll(async () => {
  const a = postgres(admin as string, { max: 1, onnotice: () => {} });
  await a.unsafe(`CREATE DATABASE "${name}"`);
  await a.end({ timeout: 5 });
  await migrateThrough(urlOf(), (journal().entries.at(-1) as { tag: string }).tag);
  sql = postgres(urlOf(), { max: 1, onnotice: () => {} });
  await sql.unsafe('SET session_replication_role = replica');
  await sql.unsafe(
    `INSERT INTO memories (project_id, source, source_ref, text_content, embedding)
     VALUES ('${PROJECT}', 'note', 'a', 'hello', '${vec(1536, 3)}'),
            ('${PROJECT}', 'note', 'p', 'POISON', '${vec(1536, 4)}')`,
  );
  await sql.unsafe(`UPDATE memories SET id = '${BAD}' WHERE source_ref = 'p'`);
  setReembedSessionOpener(reembedSession);
});

afterAll(async () => {
  setReembedSessionOpener(null);
  await resetReembedJob();
  await sql?.end({ timeout: 5 });
  const a = postgres(admin as string, { max: 1, onnotice: () => {} });
  await a.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await a.end({ timeout: 5 });
});

describe('ISS-1988: the job skips a refused row by name while the app keeps serving', () => {
  it('names the row on health, blocks the swap, serves writes, refuses embeddings by name, then finishes on accept', async () => {
    openReembedWindow(target);
    expect(reembedWindowOpen()).toBe(true);

    await reembedTick(deps());

    const health = readEmbeddingsHealth();
    expect(health.status).toBe('reembedding');
    expect(health.reembed?.state).toBe('blocked');
    expect(health.reembed?.skips).toEqual([
      { table: 'memories', id: BAD, reason: expect.stringContaining('413') },
    ]);
    expect(await columnDim(sql, 'memories')).toBe(1536);

    // the application keeps serving: a write lands while the job is blocked, with no vector
    await sql.unsafe(
      `INSERT INTO memories (project_id, source, source_ref, text_content)
       VALUES ('${PROJECT}', 'note', 'during', 'written during the window')`,
    );
    // and its embeddings calls refuse by name rather than compare 8 dimensions with 1536
    const refused = await embedQuery({ projectId: PROJECT } as never, 'x').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(EmbeddingUnavailableError);
    expect((refused as Error).message).toContain('re-embed');

    // the next tick still does not throw, and still does not swap
    await reembedTick(deps());
    expect(await columnDim(sql, 'memories')).toBe(1536);

    // accepted by name: the swap goes through, including the row written during the window
    await reembedTick(deps({ ...environment, EMBEDDINGS_REEMBED_ACCEPT_SKIPS: `memories:${BAD}` }));
    expect(reembedWindowOpen()).toBe(false);
    expect(await columnDim(sql, 'memories')).toBe(8);
    const [during] = await sql<{ has: boolean }[]>`
      SELECT embedding IS NOT NULL AS has FROM memories WHERE source_ref = 'during'`;
    expect(during?.has).toBe(true);
    expect(readEmbeddingsHealth().status).not.toBe('reembedding');
  });

  it('names a model that is refused on the window and retries, never throwing into the timer', async () => {
    openReembedWindow({ model: 'cx/other', dim: 4 });
    await expect(
      reembedTick({
        databaseUrl: urlOf(),
        environment: { EMBEDDINGS_REEMBED_MODEL: 'cx/other', EMBEDDINGS_REEMBED_DIM: '4' },
        embedder: () => async () => {
          throw new Error('400 no_credentials');
        },
      }),
    ).resolves.toBeUndefined();
    const health = readEmbeddingsHealth();
    expect(health.reembed?.state).toBe('failed');
    expect(health.reembed?.error).toContain('REEMBED_MODEL_REFUSED');
    await resetReembedJob();
  });

  it('stops retrying the same failure after REEMBED_STOP_AFTER ticks and says so by name on health', async () => {
    openReembedWindow({ model: 'cx/other', dim: 4 });
    let calls = 0;
    const failing = {
      databaseUrl: urlOf(),
      environment: { EMBEDDINGS_REEMBED_MODEL: 'cx/other', EMBEDDINGS_REEMBED_DIM: '4' },
      // a different segment number each time, as Postgres names them: still the same failure
      embedder: () => async () => {
        calls += 1;
        throw new Error(`400 no_credentials /PostgreSQL.${calls * 7919}`);
      },
    };
    for (let i = 1; i < REEMBED_STOP_AFTER; i++) {
      await reembedTick(failing);
      expect(readEmbeddingsHealth().reembed?.state).toBe('failed');
    }
    await reembedTick(failing);
    const health = readEmbeddingsHealth();
    expect(health.reembed?.state).toBe('stopped');
    expect(health.reembed?.error).toContain('REEMBED_STOPPED');
    const seen = calls;
    await reembedTick(failing);
    expect(calls).toBe(seen);
    await resetReembedJob();
  });
});

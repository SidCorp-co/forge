/**
 * ISS-1548: the re-embed of stored vectors at a new model's dimension, on a database migrated whole
 * and of its own (the step alters column types, so the shared test database is never its subject).
 * A refused model or an unembeddable row stops it by name and leaves every live column as it was.
 */

import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { columnDim, reembedStoredVectors, reembedTargetOf } from '../../src/db/reembed-vectors.js';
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

describe('ISS-1548: the re-embed stops by name and touches nothing', () => {
  it('refuses a model the gateway refuses, before any column changes', async () => {
    const refused = async () => {
      throw new Error('400 no_credentials');
    };
    await expect(reembedStoredVectors(sql, target, refused)).rejects.toThrow(
      /REEMBED_MODEL_REFUSED|cx\/embed-test cannot be embedded with: .*no_credentials/,
    );
    expect(await columnDim(sql, 'memories')).toBe(1536);
  });

  it('names the row that cannot be embedded and keeps the live column', async () => {
    await sql.unsafe(
      `INSERT INTO memories (id, project_id, source, source_ref, text_content, embedding)
       VALUES ('${BAD}', '${PROJECT}', 'note', 'c', 'POISON', '${vec(1536, 6)}')`,
    );
    const picky = async (texts: string[]) => {
      if (texts.some((t) => t === 'POISON')) throw new Error('refused this text');
      return model8(texts);
    };
    await expect(reembedStoredVectors(sql, target, picky)).rejects.toThrow(
      new RegExp(`memories row ${BAD} cannot be embedded by cx/embed-test`),
    );
    expect(await columnDim(sql, 'memories')).toBe(1536);
    const [held] = await sql<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM memories WHERE embedding IS NOT NULL`;
    expect(held?.n).toBe(3);
  });
});

describe('ISS-1548: the re-embed swaps every stored vector to the new dimension', () => {
  it('re-embeds memories and knowledge, resets item vectors, and leaves a second run nothing to do', async () => {
    const reports = await reembedStoredVectors(sql, target, model8);
    expect(reports.map((r) => [r.table, r.state, r.rows])).toEqual([
      ['memories', 'reembedded', 2],
      ['knowledge_entries', 'reembedded', 1],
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
    const again = await reembedStoredVectors(sql, target, model8);
    expect(again.every((r) => r.state === 'already_at_target')).toBe(true);
  });
});

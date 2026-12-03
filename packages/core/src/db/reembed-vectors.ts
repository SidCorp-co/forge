import { sql } from 'drizzle-orm';
import type postgres from 'postgres';
import { RefusalError } from '../lib/refusal.js';
import { db } from './client.js';

/**
 * Re-embeds the stored vectors at a new model's dimension (ISS-1548), as a step of the migrate
 * process that runs after the SQL migrations. It is not a SQL migration because a SQL migration
 * cannot call a model and cannot read the model id and dimension an owner names in configuration;
 * and it sits in `migrateAtBoot` so the deploy waits for it and a refusal stops the deploy.
 *
 * Configured by `EMBEDDINGS_REEMBED_MODEL` and `EMBEDDINGS_REEMBED_DIM` together; with neither set
 * it does nothing. A column already at the target dimension is left alone, so the step is safe on
 * every boot after the first, and a half-done run resumes from its staging column.
 *
 * Per table the new vectors are written to a staging column first; the live column is swapped for
 * it in one statement only when every vector the column held has a replacement. A row whose text
 * cannot be embedded stops the whole step, naming the table and the row, with the live column
 * untouched.
 */

export interface ReembedTarget {
  model: string;
  dim: number;
}

/** What to take from configuration: both values, or neither, never one. */
export function reembedTargetOf(
  environment: Record<string, string | undefined>,
): ReembedTarget | null {
  const model = environment.EMBEDDINGS_REEMBED_MODEL?.trim() || undefined;
  const dimText = environment.EMBEDDINGS_REEMBED_DIM?.trim() || undefined;
  if (!model && !dimText) return null;
  if (!model || !dimText) {
    throw reembedRefusal(
      'EMBEDDINGS_REEMBED_CONFIG',
      `${model ? 'EMBEDDINGS_REEMBED_DIM' : 'EMBEDDINGS_REEMBED_MODEL'} is not set: the re-embed takes both the model id and its dimension, or neither`,
    );
  }
  const dim = Number(dimText);
  if (!Number.isInteger(dim) || dim <= 0) {
    throw reembedRefusal(
      'EMBEDDINGS_REEMBED_CONFIG',
      `EMBEDDINGS_REEMBED_DIM=${dimText} is not a positive whole number`,
    );
  }
  return { model, dim };
}

function reembedRefusal(code: string, detail: string): RefusalError {
  return new RefusalError([{ code, path: '', detail }], code);
}

/** Embeds texts at the target model; the migrate process hands the real client, a test its own. */
export type ReembedEmbedder = (texts: string[]) => Promise<number[][]>;

interface VectorTable {
  table: 'memories' | 'knowledge_entries';
  /** The text each row is embedded from, as its own write path builds it. */
  text: (row: Record<string, string>) => string;
  columns: string;
  where: string;
}

const MAX_EMBED_CHARS = 8192;
const BATCH = 50;

const TABLES: VectorTable[] = [
  {
    table: 'memories',
    text: (r) => (r.text_content ?? '').slice(0, MAX_EMBED_CHARS),
    columns: 'text_content',
    where: 'true',
  },
  {
    table: 'knowledge_entries',
    text: (r) => `${r.title}\n\n${r.body}`.slice(0, MAX_EMBED_CHARS),
    columns: 'title, body',
    where: 'archived_at IS NULL',
  },
];

/** A column's dimension as pgvector keeps it (`atttypmod`), or null where the column is not there. */
export async function columnDim(sql: postgres.Sql, table: string): Promise<number | null> {
  const [row] = await sql<{ typmod: number }[]>`
    SELECT atttypmod AS typmod FROM pg_attribute
    WHERE attrelid = to_regclass(${`public.${table}`}) AND attname = 'embedding' AND NOT attisdropped
  `;
  return row ? Number(row.typmod) : null;
}

export interface ReembedReport {
  table: string;
  state: 'already_at_target' | 'reembedded';
  rows: number;
}

export async function reembedStoredVectors(
  sql: postgres.Sql,
  target: ReembedTarget,
  embedBatch: ReembedEmbedder,
  log: (line: string) => void = () => undefined,
): Promise<ReembedReport[]> {
  // the model answers one probe before anything is touched: a refused model stops the step here
  await probe(embedBatch, target);

  const reports: ReembedReport[] = [];
  for (const t of TABLES) {
    const have = await columnDim(sql, t.table);
    if (have === null) {
      throw reembedRefusal('REEMBED_COLUMN_MISSING', `${t.table}.embedding does not exist`);
    }
    if (have === target.dim) {
      reports.push({ table: t.table, state: 'already_at_target', rows: 0 });
      continue;
    }
    const rows = await stageAndSwap(sql, t, target, embedBatch);
    log(`[migrate] re-embedded ${rows} ${t.table} rows at ${target.model} (${target.dim})`);
    reports.push({ table: t.table, state: 'reembedded', rows });
  }
  await markItemsForRewrite(sql, target);
  return reports;
}

async function probe(embedBatch: ReembedEmbedder, target: ReembedTarget): Promise<void> {
  try {
    const [vec] = await embedBatch(['probe']);
    if (!vec || vec.length !== target.dim) {
      throw new Error(`answered ${vec?.length ?? 0} dimensions, expected ${target.dim}`);
    }
  } catch (err) {
    throw reembedRefusal(
      'REEMBED_MODEL_REFUSED',
      `model ${target.model} cannot be embedded with: ${(err as Error).message}. No stored vector was touched.`,
    );
  }
}

async function stageAndSwap(
  sql: postgres.Sql,
  t: VectorTable,
  target: ReembedTarget,
  embedBatch: ReembedEmbedder,
): Promise<number> {
  const table = sql(t.table);
  await sql`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS embedding_next ${sql.unsafe(`vector(${target.dim})`)}`;
  let done = 0;
  for (;;) {
    const rows = await sql.unsafe<Record<string, string>[]>(
      `SELECT id::text AS id, ${t.columns} FROM "${t.table}"
       WHERE ${t.where} AND embedding IS NOT NULL AND embedding_next IS NULL
       ORDER BY id LIMIT ${BATCH}`,
    );
    if (rows.length === 0) break;
    const vectors = await embedAll(rows, t, target, embedBatch);
    for (const [i, row] of rows.entries()) {
      const literal = `[${(vectors[i] as number[]).join(',')}]`;
      await sql`UPDATE ${table} SET embedding_next = ${literal}::vector WHERE id = ${row.id as string}::uuid`;
    }
    done += rows.length;
  }
  // rows outside `where` (archived knowledge) keep a vector at the old dimension: they are cleared,
  // since a vector of the wrong width cannot stay in the column
  await sql.unsafe(
    `UPDATE "${t.table}" SET embedding = NULL WHERE NOT (${t.where}) AND embedding IS NOT NULL`,
  );
  const [left] = await sql.unsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n FROM "${t.table}" WHERE embedding IS NOT NULL AND embedding_next IS NULL`,
  );
  if (left && left.n > 0) {
    throw reembedRefusal(
      'REEMBED_ROWS_LEFT',
      `${t.table} still holds ${left.n} vectors with no replacement; the live column was not swapped`,
    );
  }
  await sql.begin(async (tx) => {
    await tx.unsafe(
      `ALTER TABLE "${t.table}" ALTER COLUMN embedding TYPE vector(${target.dim}) USING embedding_next`,
    );
    await tx.unsafe(`ALTER TABLE "${t.table}" DROP COLUMN embedding_next`);
  });
  return done;
}

/** A batch's vectors; when the batch fails, each row alone, so the refusal names the row that cannot. */
async function embedAll(
  rows: Record<string, string>[],
  t: VectorTable,
  target: ReembedTarget,
  embedBatch: ReembedEmbedder,
): Promise<number[][]> {
  try {
    return await embedBatch(rows.map((r) => t.text(r)));
  } catch {
    const out: number[][] = [];
    for (const row of rows) {
      try {
        const [vec] = await embedBatch([t.text(row)]);
        if (!vec) throw new Error('no vector answered');
        out.push(vec);
      } catch (err) {
        throw reembedRefusal(
          'REEMBED_ROW_REFUSED',
          `${t.table} row ${row.id} cannot be embedded by ${target.model}: ${(err as Error).message}. The live column was not swapped.`,
        );
      }
    }
    return out;
  }
}

/**
 * Item vectors are written by their owners' own writer from the item's head, so their rows are not
 * rebuilt from text here: each is set to `failed` with no vector, and the item backfill sweep
 * (`knowledge/embedding-backfill.ts`) re-runs the writer at the configured model.
 */
async function markItemsForRewrite(sql: postgres.Sql, target: ReembedTarget): Promise<void> {
  const dim = await columnDim(sql, 'item_embeddings');
  if (dim === null || dim === target.dim) return;
  await sql.begin(async (tx) => {
    await tx.unsafe(
      `UPDATE item_embeddings SET embedding = NULL, model = NULL, status = 'failed',
         error = 'embedding model changed to ${target.model.replace(/'/g, "''")}: awaiting re-embed'
       WHERE embedding IS NOT NULL`,
    );
    await tx.unsafe(
      `ALTER TABLE item_embeddings ALTER COLUMN embedding TYPE vector(${target.dim}) USING NULL`,
    );
  });
}

/** The dimension of the column the boot checks `EMBEDDINGS_DIM` against: `memories.embedding`, read where it lives. */
export async function storedEmbeddingDim(): Promise<number | null> {
  const [row] = await db.execute<{ typmod: number }>(
    sql`SELECT atttypmod AS typmod FROM pg_attribute WHERE attrelid = to_regclass('public.memories') AND attname = 'embedding' AND NOT attisdropped`,
  );
  return row ? Number(row.typmod) : null;
}

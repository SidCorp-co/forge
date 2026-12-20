import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import type { ReembedSkip, ReembedTableStatus } from '../lib/reembed-status.js';
import { RefusalError } from '../lib/refusal.js';
import { db } from './client.js';

/**
 * Re-embeds the stored vectors at a new model's dimension (ISS-1548, moved off the boot path by
 * ISS-1988). It is a background job of the serving core (`db/reembed-job.ts` runs a slice of it on
 * a timer), not a SQL migration, because a SQL migration cannot call a model or read the model id
 * and dimension an owner names in configuration; and not a step of the boot migrate, because a
 * migrate that waits on a model keeps the API answering 503 for as long as it runs and one refused
 * row would stop the boot.
 *
 * Configured by `EMBEDDINGS_REEMBED_MODEL` and `EMBEDDINGS_REEMBED_DIM` together, read by the
 * running core; with neither set it does nothing. A column already at the target dimension is left
 * alone, so a slice is safe at any time, and a restart resumes from the staging columns.
 *
 * Per table the new vectors are written to a staging column (`embedding_next`, with the time it
 * was staged and, for a refused row, the reason) in bounded batches. The live column is swapped for
 * it in one transaction only when every row has a vector or an accepted skip. A row edited after it
 * was staged is staged again. A row the model refuses for its own text (HTTP 400, 413, 422: an
 * input over the token limit) is skipped by name, never stops the job; an unavailable model stops
 * the slice and the next one retries.
 *
 * The skip rule, decided: the swap is blocked while any skip stands unresolved. A skip is resolved
 * by editing the row's text (it is staged again) or accepted by naming it in
 * `EMBEDDINGS_REEMBED_ACCEPT_SKIPS` (`<table>:<id>,...`, or `all`); an accepted row is swapped with
 * no vector and found by keyword until the backfill sweep embeds it. Skips are on health.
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

/** Embeds texts at the target model; the job hands the real client, a test its own. */
export type ReembedEmbedder = (texts: string[]) => Promise<number[][]>;

/**
 * What an embedder throws for one input the model will not take (an input over its token limit):
 * the row is the problem, not the model. Anything else an embedder throws is the model being
 * unavailable, which stops the slice and is retried.
 */
export function isRowRefusal(err: unknown): boolean {
  return (err as { inputRefused?: unknown } | null)?.inputRefused === true;
}

interface VectorTable {
  table: 'memories' | 'knowledge_entries';
  /** The text each row is embedded from, as its own write path builds it. */
  text: (row: Record<string, string>) => string;
  columns: string;
  where: string;
}

const MAX_EMBED_CHARS = 8192;
const BATCH = 50;
/** Skips named on health; the count is always whole. */
export const SKIPS_SHOWN = 50;
const SKIP_REASON_CHARS = 300;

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

/** The tables whose stored vectors are not yet at `dim`: every one the re-embed changes. */
export async function tablesNotAt(sql: postgres.Sql, dim: number): Promise<string[]> {
  const behind: string[] = [];
  for (const table of [...TABLES.map((t) => t.table), 'item_embeddings']) {
    const have = await columnDim(sql, table);
    if (have !== null && have !== dim) behind.push(table);
  }
  return behind;
}

/**
 * The job's own database session: one connection, and `max_parallel_workers_per_gather = 0` so
 * none of its queries asks Postgres for a parallel-query shared-memory segment. The default 64 MB
 * `/dev/shm` of a container refuses a 64 MB parallel-hash segment ("could not resize shared memory
 * segment ... No space left on device"), which the first re-embed on dev hit. `lock_timeout` bounds
 * the swap's wait for the lock the application's own writes hold.
 */
export function reembedSession(databaseUrl: string): postgres.Sql {
  return postgres(databaseUrl, {
    max: 1,
    onnotice: () => undefined,
    // a string: the driver drops a numeric 0 from the startup parameters
    connection: {
      max_parallel_workers_per_gather: '0',
      lock_timeout: SWAP_LOCK_TIMEOUT_MS,
    },
  });
}

const SWAP_LOCK_TIMEOUT_MS = 10_000;

/**
 * Inside the transaction of a column-type ALTER, which rebuilds the vector index: no parallel
 * index build (its DSM segment is what a container's 64 MB `/dev/shm` refuses, ISS-1988) and a
 * private `maintenance_work_mem`. `max_parallel_workers_per_gather` on the session does not cover
 * maintenance work, so each ALTER transaction sets it itself, `LOCAL`, and it ends with it.
 */
async function fitIndexRebuild(tx: postgres.TransactionSql): Promise<void> {
  await tx.unsafe('SET LOCAL max_parallel_maintenance_workers = 0');
  await tx.unsafe("SET LOCAL maintenance_work_mem = '64MB'");
}

export interface ReembedSliceOptions {
  /** Batches of up to 50 rows one slice may stage before it returns, so a slice stays short. */
  maxBatches?: number;
  /** Skips an owner accepted, as `<table>:<id>` keys, or `all`. */
  accepted?: ReadonlySet<string>;
  log?: (line: string) => void;
}

export type ReembedTableProgress = ReembedTableStatus;

export interface ReembedSliceResult {
  /** Every column is at the target and the item vectors are reset: the job is finished. */
  done: boolean;
  tables: ReembedTableProgress[];
  /** Rows the model refused, capped at SKIPS_SHOWN; `skipCount` is the whole count. */
  skips: ReembedSkip[];
  skipCount: number;
}

/** The accepted skips an owner named: `<table>:<id>` keys or `all`; a malformed entry is refused by name. */
export function acceptedSkipsOf(
  environment: Record<string, string | undefined>,
): ReadonlySet<string> {
  const raw = environment.EMBEDDINGS_REEMBED_ACCEPT_SKIPS?.trim();
  if (!raw) return new Set();
  const keys = raw
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  for (const key of keys) {
    const ok =
      key === 'all' ||
      TABLES.some((t) => key.startsWith(`${t.table}:`) && key.length > t.table.length + 1);
    if (!ok) {
      throw reembedRefusal(
        'EMBEDDINGS_REEMBED_CONFIG',
        `EMBEDDINGS_REEMBED_ACCEPT_SKIPS entry "${key}" is not "all" or "<table>:<id>" with table memories or knowledge_entries`,
      );
    }
  }
  return new Set(keys);
}

function isAccepted(accepted: ReadonlySet<string>, table: string, id: string): boolean {
  return accepted.has('all') || accepted.has(`${table}:${id}`);
}

/**
 * One bounded slice of the re-embed: probes the model, then per table stages up to `maxBatches`
 * batches, and swaps the column when nothing is left to stage and no unaccepted skip stands.
 * Calling it again continues where the last stopped; nothing is held between calls but the
 * staging columns.
 */
export async function reembedSlice(
  sql: postgres.Sql,
  target: ReembedTarget,
  embedBatch: ReembedEmbedder,
  { maxBatches = 20, accepted = new Set(), log = () => undefined }: ReembedSliceOptions = {},
): Promise<ReembedSliceResult> {
  // the model answers one probe before anything is touched: a refused model stops the slice here
  await probe(embedBatch, target);

  const tables: ReembedTableProgress[] = [];
  const skips: ReembedSkip[] = [];
  let skipCount = 0;
  let budget = maxBatches;
  for (const t of TABLES) {
    const have = await columnDim(sql, t.table);
    if (have === null) {
      throw reembedRefusal('REEMBED_COLUMN_MISSING', `${t.table}.embedding does not exist`);
    }
    if (have === target.dim) {
      tables.push({ table: t.table, state: 'already_at_target', staged: 0, total: 0 });
      continue;
    }
    const progress = await stageAndSwap(sql, t, target, embedBatch, accepted, budget, log);
    budget = progress.budgetLeft;
    tables.push(progress.table);
    skipCount += progress.skipCount;
    skips.push(...progress.skips);
  }
  const swapped = tables.every((t) => t.state === 'already_at_target' || t.state === 'swapped');
  if (swapped) await markItemsForRewrite(sql, target);
  return { done: swapped, tables, skips: skips.slice(0, SKIPS_SHOWN), skipCount };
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

/** Rows still to stage: never staged, or edited since they were (a skipped row edited is tried again). */
const NEEDS_STAGING = (where: string) =>
  `${where} AND ((embedding_next IS NULL AND embedding_next_skip IS NULL) OR embedding_next_at < updated_at)`;

async function stageAndSwap(
  sql: postgres.Sql,
  t: VectorTable,
  target: ReembedTarget,
  embedBatch: ReembedEmbedder,
  accepted: ReadonlySet<string>,
  budgetIn: number,
  log: (line: string) => void,
): Promise<{
  table: ReembedTableProgress;
  budgetLeft: number;
  skips: ReembedSkip[];
  skipCount: number;
}> {
  const table = sql(t.table);
  await sql`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS embedding_next ${sql.unsafe(`vector(${target.dim})`)}`;
  await sql`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS embedding_next_at timestamptz`;
  await sql`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS embedding_next_skip text`;
  let budget = budgetIn;
  while (budget > 0) {
    const rows = await sql.unsafe<Record<string, string>[]>(
      `SELECT id::text AS id, ${t.columns} FROM "${t.table}"
       WHERE ${NEEDS_STAGING(t.where)} ORDER BY id LIMIT ${BATCH}`,
    );
    if (rows.length === 0) break;
    budget -= 1;
    const outcomes = await embedAll(rows, t, embedBatch);
    for (const [i, row] of rows.entries()) {
      const outcome = outcomes[i] as number[] | { skip: string };
      if (Array.isArray(outcome)) {
        const literal = `[${outcome.join(',')}]`;
        await sql`UPDATE ${table} SET embedding_next = ${literal}::vector, embedding_next_skip = NULL, embedding_next_at = now() WHERE id = ${row.id as string}::uuid`;
      } else {
        const reason = outcome.skip.slice(0, SKIP_REASON_CHARS);
        log(`[reembed] skipped ${t.table} row ${row.id}: ${reason}`);
        await sql`UPDATE ${table} SET embedding_next = NULL, embedding_next_skip = ${reason}, embedding_next_at = now() WHERE id = ${row.id as string}::uuid`;
      }
    }
  }

  const [counts] = await sql.unsafe<{ staged: number; total: number; left: number }[]>(
    `SELECT count(*) FILTER (WHERE embedding_next IS NOT NULL)::int AS staged,
            count(*)::int AS total,
            count(*) FILTER (WHERE ${NEEDS_STAGING('true')})::int AS left
     FROM "${t.table}" WHERE ${t.where}`,
  );
  const skipRows = await sql.unsafe<{ id: string; reason: string }[]>(
    `SELECT id::text AS id, embedding_next_skip AS reason FROM "${t.table}"
     WHERE ${t.where} AND embedding_next_skip IS NOT NULL ORDER BY embedding_next_at DESC, id`,
  );
  const standing = skipRows.filter((r) => !isAccepted(accepted, t.table, r.id));
  const skipsOut = standing
    .slice(0, SKIPS_SHOWN)
    .map((r) => ({ table: t.table, id: r.id, reason: r.reason }));
  const progress = (state: ReembedTableProgress['state']): ReembedTableProgress => ({
    table: t.table,
    state,
    staged: counts?.staged ?? 0,
    total: counts?.total ?? 0,
  });
  if ((counts?.left ?? 0) > 0) {
    return {
      table: progress('staging'),
      budgetLeft: budget,
      skips: skipsOut,
      skipCount: standing.length,
    };
  }
  if (standing.length > 0) {
    return {
      table: progress('blocked_by_skips'),
      budgetLeft: budget,
      skips: skipsOut,
      skipCount: standing.length,
    };
  }
  const swapped = await swap(sql, t, target);
  if (swapped) log(`[reembed] swapped ${t.table} to ${target.model} (${target.dim})`);
  return {
    table: progress(swapped ? 'swapped' : 'staging'),
    budgetLeft: budget,
    skips: [],
    skipCount: 0,
  };
}

/**
 * The swap, in one transaction under the table's exclusive lock: what a write staged out of sight
 * since the last look is counted again under the lock, and a table with such a row is left for the
 * next slice. Rows outside `where` (archived knowledge) and accepted skips have no replacement and
 * leave the swap with no vector, since a vector of the wrong width cannot stay in the column.
 */
async function swap(sql: postgres.Sql, t: VectorTable, target: ReembedTarget): Promise<boolean> {
  try {
    return await sql.begin(async (tx) => {
      await fitIndexRebuild(tx);
      await tx.unsafe(`LOCK TABLE "${t.table}" IN ACCESS EXCLUSIVE MODE`);
      const [left] = await tx.unsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM "${t.table}" WHERE ${NEEDS_STAGING(t.where)}`,
      );
      if (left && left.n > 0) return false;
      await tx.unsafe(
        `ALTER TABLE "${t.table}" ALTER COLUMN embedding TYPE vector(${target.dim}) USING embedding_next`,
      );
      await tx.unsafe(
        `ALTER TABLE "${t.table}" DROP COLUMN embedding_next, DROP COLUMN embedding_next_at, DROP COLUMN embedding_next_skip`,
      );
      return true;
    });
  } catch (err) {
    // the application's own writes hold the lock past `lock_timeout`: the next slice asks again
    if ((err as { code?: string }).code === '55P03') return false;
    throw err;
  }
}

/**
 * A batch's outcomes; when the batch fails, each row alone, so a refused row is named and the
 * rest still get their vectors. A row the model refuses for its own text is a skip; any other
 * failure is the model being unavailable and ends the slice.
 */
async function embedAll(
  rows: Record<string, string>[],
  t: VectorTable,
  embedBatch: ReembedEmbedder,
): Promise<Array<number[] | { skip: string }>> {
  try {
    return await embedBatch(rows.map((r) => t.text(r)));
  } catch {
    const out: Array<number[] | { skip: string }> = [];
    for (const row of rows) {
      try {
        const [vec] = await embedBatch([t.text(row)]);
        if (!vec) throw new Error('no vector answered');
        out.push(vec);
      } catch (err) {
        if (!isRowRefusal(err)) {
          throw reembedRefusal(
            'REEMBED_MODEL_UNAVAILABLE',
            `${t.table} row ${row.id}: the model did not answer (${(err as Error).message}); no column was swapped, the next slice retries`,
          );
        }
        out.push({ skip: (err as Error).message });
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
    await fitIndexRebuild(tx);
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

/** Every stored vector column's dimension, by table: the three the re-embed changes. */
export async function storedEmbeddingDims(): Promise<Record<string, number>> {
  const rows = await db.execute<{ table_name: string; typmod: number }>(
    sql`SELECT c.relname AS table_name, a.atttypmod AS typmod
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        WHERE c.relname IN ('memories', 'knowledge_entries', 'item_embeddings')
          AND c.relnamespace = 'public'::regnamespace
          AND a.attname = 'embedding' AND NOT a.attisdropped`,
  );
  return Object.fromEntries(rows.map((r) => [r.table_name, Number(r.typmod)]));
}

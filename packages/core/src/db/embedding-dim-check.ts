// ISS-2002: EMBEDDINGS_DIM is the model's size, as the client asserts it on every answer.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { logger } from '../lib/logger.js';
import { SHIPPED_MIGRATIONS_FOLDER } from './migrate.js';
import { storedEmbeddingDims } from './reembed-vectors.js';
import { MEMORY_EMBEDDING_DIM } from './schema-types.js';

export const EMBEDDING_DIM_CHECK = 'embedding-dim';
export const EMBEDDING_TABLES = ['memories', 'knowledge_entries'] as const;

export interface EmbeddingDims {
  model: number;
  declared: number;
  snapshot: { file: string; dims: Record<string, number | null> };
  live: Record<string, number | null>;
}

export interface EmbeddingDimVerdict {
  check: typeof EMBEDDING_DIM_CHECK;
  ok: boolean;
  model: number;
  mismatches: string[];
}

export function embeddingDimVerdict(d: EmbeddingDims): EmbeddingDimVerdict {
  const want = d.model;
  const mismatches: string[] = [];
  const differs = (what: string, have: number | null | undefined, fix: string) => {
    if (have !== want)
      mismatches.push(`${what} is ${have ?? 'absent'}, the model's is ${want}: ${fix}`);
  };
  differs('MEMORY_EMBEDDING_DIM (db/schema-types.ts)', d.declared, 'change the constant');
  for (const table of EMBEDDING_TABLES) {
    differs(
      `${table}.embedding in ${d.snapshot.file}`,
      d.snapshot.dims[table],
      'take the migration that changes it, so its snapshot says the new size',
    );
    differs(
      `the live ${table}.embedding column`,
      d.live[table],
      'run the re-embed (EMBEDDINGS_REEMBED_MODEL, EMBEDDINGS_REEMBED_DIM)',
    );
  }
  return { check: EMBEDDING_DIM_CHECK, ok: mismatches.length === 0, model: want, mismatches };
}

const VECTOR = /^vector\((\d+)\)$/;

export function latestSnapshotDims(folder = SHIPPED_MIGRATIONS_FOLDER): EmbeddingDims['snapshot'] {
  const meta = join(folder, 'meta');
  const file = readdirSync(meta)
    .filter((f) => /^\d+_snapshot\.json$/.test(f))
    .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
    .at(-1);
  if (!file) throw new Error(`${EMBEDDING_DIM_CHECK}: no migration snapshot under ${meta}`);
  const tables = (
    JSON.parse(readFileSync(join(meta, file), 'utf8')) as {
      tables: Record<string, { columns: Record<string, { type: string }> }>;
    }
  ).tables;
  const dims: Record<string, number | null> = {};
  for (const table of EMBEDDING_TABLES) {
    const type = tables[`public.${table}`]?.columns.embedding?.type ?? '';
    const m = VECTOR.exec(type);
    dims[table] = m ? Number(m[1]) : null;
  }
  return { file: `drizzle/migrations/meta/${file}`, dims };
}

let last: EmbeddingDimVerdict | null = null;

export async function runEmbeddingDimCheck(model: number): Promise<EmbeddingDimVerdict> {
  try {
    const live = await storedEmbeddingDims();
    last = embeddingDimVerdict({
      model,
      declared: MEMORY_EMBEDDING_DIM,
      snapshot: latestSnapshotDims(),
      live: Object.fromEntries(EMBEDDING_TABLES.map((t) => [t, live[t] ?? null])),
    });
  } catch (err) {
    const why = `could not run: ${(err as Error).message}`;
    last = { check: EMBEDDING_DIM_CHECK, ok: false, model, mismatches: [why] };
  }
  if (!last.ok) logger.error({ mismatches: last.mismatches }, `${EMBEDDING_DIM_CHECK}: failed`);
  return last;
}

export const embeddingDimStatus = (): EmbeddingDimVerdict | null => last;

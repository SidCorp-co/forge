import { type SQL, sql } from 'drizzle-orm';
import { customType } from 'drizzle-orm/pg-core';

/**
 * The dimension of the stored embedding vectors the schema types describe: `BAAI/bge-m3`
 * (ISS-1988, owner ruling 2026-12-21: 1024 dims, no query prefix; moved with the swap, as the recorded decision keeps the job and moves this with it). The
 * migration chain still creates `vector(1536)` and the re-embed job (`db/reembed-job.ts`) swaps each
 * column to the dim it is configured with, so a deployment's real dim is its column's, read by the boot
 * and refused by name against `EMBEDDINGS_DIM` when they differ (`openReembedWindowAtBoot`); no migration
 * rewrites a column here, which would drop the vectors of a deployment not yet re-embedded.
 */
export const MEMORY_EMBEDDING_DIM = 1024;

export const pgVector = (dim: number) =>
  customType<{ data: number[]; driverData: string }>({
    dataType() {
      return `vector(${dim})`;
    },
    toDriver(v) {
      return `[${v.join(',')}]`;
    },
    fromDriver(v) {
      return typeof v === 'string' ? (JSON.parse(v) as number[]) : (v as number[]);
    },
  });

export const tsVector = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'tsvector';
  },
});

/** The `ident_search` column: the row's text with camelCase, `_`, `/`, `.`, `:` and `-` split into `simple`-config words, so `LITELLM_API` finds `LITELLM_API_URL` and `cascade` finds `runs-cascade.ts`. */
export const identSearchColumn = (text: () => SQL) =>
  tsVector('ident_search').generatedAlwaysAs(
    (): SQL => sql`to_tsvector('simple', forge_identifier_words(${text()}))`,
  );

/** The query side of the identifier arm: the same split, as a phrase, so the words must stand adjacent — `ISS-26` does not match a row that has `iss` and `26` apart. */
export const identifierTsQuery = (query: string): SQL =>
  sql`phraseto_tsquery('simple', forge_identifier_words(${query}))`;

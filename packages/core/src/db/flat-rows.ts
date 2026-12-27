// A flat select's rows, decoded by one decoder a column chosen once a statement. Drizzle's own mapper
// asks `is()` of every field of every row and walks each field's path: at a needs-you read's row counts
// that and its garbage were a large share of the process's time (ISS-2304). The statement, its
// parameters and each column's decoder are drizzle's, so a row reads as drizzle would answer it.

import { Column, is, SQL } from 'drizzle-orm';
import { db } from './client.js';

interface Decoder {
  mapFromDriverValue(value: unknown): unknown;
}

function decoderOf(field: unknown): Decoder {
  if (is(field, Column)) return field;
  if (is(field, SQL)) return (field as unknown as { decoder: Decoder }).decoder;
  if (is(field, SQL.Aliased))
    return (field as unknown as { sql: { decoder: Decoder } }).sql.decoder;
  throw new Error('flat-rows: a selected field is no column or sql expression; select it flat');
}

/** The rows of `query`, a select of exactly `fields` in their order. Pool reads only, never a transaction's. */
export async function flatRows<R>(
  fields: Record<string, unknown>,
  query: PromiseLike<R[]> & { toSQL(): { sql: string; params: unknown[] } },
): Promise<R[]> {
  const keys = Object.keys(fields);
  const decoders = keys.map((k) => decoderOf(fields[k]));
  const { sql: text, params } = query.toSQL();
  const rows = (await db.$client.unsafe(text, params as never[]).values()) as unknown[][];
  const out = new Array<R>(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as unknown[];
    const made: Record<string, unknown> = {};
    for (let c = 0; c < keys.length; c++) {
      const value = row[c];
      made[keys[c] as string] =
        value === null ? null : (decoders[c] as Decoder).mapFromDriverValue(value);
    }
    out[i] = made as R;
  }
  return out;
}

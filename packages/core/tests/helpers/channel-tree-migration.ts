import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import type { Executor } from '../../src/conversations/db-executor.js';

/** Run the statements of the ISS-2109 migration that open with `head`, over rows a test planted. */
export async function runMigrationStatements(tx: Executor, head: string): Promise<number> {
  const file = readFileSync(
    new URL(
      '../../drizzle/migrations/0825_a_ruling_carries_when_it_was_said_and_one_issue_holds_one_open_root.sql',
      import.meta.url,
    ),
    'utf8',
  );
  const found = file
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter((s) => s.startsWith(head));
  for (const statement of found) await tx.execute(sql.raw(statement));
  return found.length;
}

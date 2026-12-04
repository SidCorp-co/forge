import type { ReleaseRangeDryRun } from '@forge/contracts/release-range-dry-run';
import { prismaMigrationsOf, unrecognisedMigrationsOf } from './range-migrations.js';

/** The migration reading `recordRange` keeps for a range, of changed paths alone: it reads and writes nothing. */
export function rangeDryRun(
  changes: readonly { path: string; change: 'added' | 'changed' | 'removed' }[],
): ReleaseRangeDryRun {
  return {
    migrations: prismaMigrationsOf(changes),
    unrecognisedMigrations: unrecognisedMigrationsOf(changes),
  };
}

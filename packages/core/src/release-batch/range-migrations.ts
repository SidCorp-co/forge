/**
 * Migrations a release range carries that the drizzle journal does not name (ISS-1591): a Prisma
 * migration (`<dir>/prisma/migrations/<timestamp>_<name>/migration.sql`) added in the range is a
 * migration. Any other path under a migration-like directory (`migrations`, `migration`, `migrate`,
 * `alembic/versions`), and a changed or removed Prisma migration, is named, never read as no
 * schema change.
 */

/** A Prisma migration's SQL, in its own timestamped folder. */
export const PRISMA_MIGRATION = /(^|\/)prisma\/migrations\/\d[^/]*\/migration\.sql$/;
/** Prisma's lock file beside its migrations: not a migration. */
const PRISMA_LOCK = /(^|\/)prisma\/migrations\/migration_lock\.toml$/;
/** Files drizzle keeps beside its journal: its `.sql` entries (named by the journal) and `meta/*.json`. */
const DRIZZLE_OWN = /(^|\/)drizzle\/(migrations\/)?(meta\/[^/]+\.json|[^/]+\.sql)$/;
/** A folder named migrations, migration or migrate (Rails, Flyway, Knex...), or Alembic's `versions`. */
const MIGRATION_LIKE = /(^|\/)(migrations?|migrate)\/|(^|\/)alembic\/versions\//;

interface Changed {
  readonly path: string;
  readonly change: 'added' | 'changed' | 'removed';
}

const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort((a, b) => a.localeCompare(b, 'en'));

/** Prisma migration files the range adds. */
export function prismaMigrationsOf(changes: readonly Changed[]): string[] {
  return sorted(
    changes.filter((c) => c.change === 'added' && PRISMA_MIGRATION.test(c.path)).map((c) => c.path),
  );
}

/**
 * Paths under a migration-like directory that are neither a drizzle file nor an added Prisma
 * migration, plus a Prisma migration the range changed or removed: `migrations` lists additions only.
 */
export function unrecognisedMigrationsOf(changes: readonly Changed[]): string[] {
  return sorted(
    changes
      .filter(
        ({ path: p, change }) =>
          MIGRATION_LIKE.test(p) &&
          !DRIZZLE_OWN.test(p) &&
          !PRISMA_LOCK.test(p) &&
          (!PRISMA_MIGRATION.test(p) || change !== 'added'),
      )
      .map((c) => c.path),
  );
}

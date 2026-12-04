// ISS-1597: a release range's migration reading as a read-only dry run. A caller sends the changed
// paths of a range it made up or read; the answer is what `recordRange` would keep as `migrations`
// and `unrecognisedMigrations` for them, and nothing is recorded.

import { z } from "zod";
import { RELEASE_RANGE_CHANGES } from "./release-page.js";

/** The changed files to read, as `release-batches/:runId/range` names them. */
export const ReleaseRangeDryRunBodySchema = z.strictObject({
	changes: z
		.array(
			z.strictObject({
				path: z.string().trim().min(1).max(1000),
				change: z.enum(RELEASE_RANGE_CHANGES),
			}),
		)
		.max(20_000),
});
export type ReleaseRangeDryRunBody = z.infer<
	typeof ReleaseRangeDryRunBodySchema
>;

/** The migration reading of those paths: Prisma migrations added, and migration-like paths not recognised. */
export const ReleaseRangeDryRunSchema = z.strictObject({
	/** Prisma migration files the paths add; a drizzle migration is named by its journal's text, which a dry run is not sent. */
	migrations: z.array(z.string()),
	/** Paths under a `migrations/` directory that are neither a drizzle file nor a Prisma migration. */
	unrecognisedMigrations: z.array(z.string()),
});
export type ReleaseRangeDryRun = z.infer<typeof ReleaseRangeDryRunSchema>;

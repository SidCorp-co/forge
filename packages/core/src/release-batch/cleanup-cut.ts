import { and, eq, sql } from 'drizzle-orm';
import { cleanupRunHead } from '../cleanup/index.js';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';
import { waitingAtSql } from '../issues/index.js';
import { RELEASE_GATE_STATUS } from './gate.js';
import type { CleanupCarried } from './prompt.js';
import { refuseRelease } from './refuse.js';
import { releasesAt, shippedReleaseRuns } from './shipped-releases.js';

export async function issuesWaiting(projectId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: issues.id })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), waitingAtSql(sql`${issues}`, RELEASE_GATE_STATUS)))
    .limit(1);
  return row !== undefined;
}

/** The cleanup run a cut names (REQ-158), refused by name before anything is claimed. */
export async function cleanupCarriedOf(
  projectId: string,
  args: { cleanupRun?: string | undefined; issueIds: readonly string[]; naming?: unknown },
): Promise<CleanupCarried | null> {
  const fire = args.cleanupRun;
  if (fire === undefined) return null;
  const read = await cleanupRunHead(projectId, fire);
  if (read.kind === 'unknown') {
    throw refuseRelease(
      'RELEASE_CLEANUP_RUN_UNKNOWN',
      `\`cleanupRun\` ${fire} is no fire of this project's cleanup schedule: name the fire the cleanup brief named, the \`fire\` its report sent (GET /api/projects/${projectId}/cleanup-reports). No release was cut.`,
      '/cleanupRun',
    );
  }
  if (read.kind === 'unreported') {
    throw refuseRelease(
      'RELEASE_CLEANUP_UNREPORTED',
      `Cleanup run ${fire} has filed no report, so nothing says which head its landings reach: it reports once, last (POST /api/projects/${projectId}/cleanup-reports with \`fire\`), then cut again. No release was cut.`,
      '/cleanupRun',
    );
  }
  const shipped = releasesAt(read.head, await shippedReleaseRuns(projectId)).at(-1);
  if (shipped) {
    throw refuseRelease(
      'RELEASE_CLEANUP_NOTHING_NEW',
      `Cleanup run ${fire} left ${read.head.slice(0, 7)} on \`${read.branch}\`, the commit release ${shipped.version} already shipped, so its landings are released and there is nothing to cut. No release was cut.`,
      '/cleanupRun',
    );
  }
  if (args.issueIds.length === 0 && !args.naming) {
    throw refuseRelease(
      'RELEASE_CLEANUP_UNNAMED',
      "A release carrying only a cleanup run's landings has no issue note to say what changed: send `name` and `summary`, in the words a user reads, saying what they see change (or that nothing they see does). No release was cut.",
      '/name',
    );
  }
  return { run: read.run, branch: read.branch, head: read.head };
}

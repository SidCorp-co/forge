// A watch is stored on the issue (ISS-1638). Wrong input is refused by name: an unreadable source, a
// pattern Postgres cannot compile, a deadline already past, an issue that is not in the project, and
// for a workflow run log a project with no connection or a workflow its store does not hold.

import type { WatchRefusalCode } from '@forge/contracts/issues';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { issues } from '../../db/schema.js';
import {
  issueWatches,
  WATCH_SOURCES,
  type WatchScope,
  type WatchSource,
} from '../../db/schema-issue-watches.js';
import { refuser } from '../../lib/refusal.js';
import { runLogScope } from './watch-runs.js';
import { isReadableSource, READABLE_WATCH_SOURCES } from './watch-sources.js';

const refuseWatch = refuser<WatchRefusalCode>('WATCH_REFUSED');

export interface NewWatch {
  issueId: string;
  criterion?: number | undefined;
  source: string;
  scope?: WatchScope | undefined;
  expectedPattern: string;
  badPattern: string;
  since?: Date | undefined;
  deadline: Date;
  createdBy: string;
}

/** Refuse a deadline that is not ahead of `now`. */
export function assertDeadlineAhead(deadline: Date, now: Date): void {
  if (deadline.getTime() <= now.getTime()) {
    throw refuseWatch(
      'WATCH_DEADLINE_PAST',
      '`deadline` is not in the future: a watch with no time to observe would be unwitnessed on arrival.',
      'deadline',
    );
  }
}

/** Refuse a pattern Postgres cannot compile, naming its field. */
export async function assertCompiles(field: string, pattern: string): Promise<void> {
  try {
    // an empty-string match is the cheapest way to make Postgres compile the expression
    await db.execute(sqlOf(pattern));
  } catch {
    throw refuseWatch(
      'WATCH_PATTERN_INVALID',
      `\`${field}\` is not a Postgres regular expression: ${JSON.stringify(pattern.slice(0, 80))}. Send a pattern \`~\` accepts, for example \`error|timeout\`.`,
      field,
    );
  }
}

import { sql } from 'drizzle-orm';

const sqlOf = (pattern: string) => sql`SELECT '' ~ ${pattern}`;

/** The scope a watch is stored with: a run log's workflow is checked against the connected store. */
async function scopeOf(source: string, scope: WatchScope, projectId: string): Promise<WatchScope> {
  if (source === 'workflow_runs') return runLogScope(projectId, scope);
  if (scope.workflow !== undefined || scope.shop !== undefined) {
    throw refuseWatch(
      'WATCH_SCOPE_INVALID',
      `\`scope.workflow\` and \`scope.shop\` narrow a \`workflow_runs\` watch; a \`${source}\` watch takes \`scope.kind\` alone.`,
      'scope',
    );
  }
  return scope;
}

/** Store a watch on an issue, or refuse it by name. */
export async function addWatch(input: NewWatch, now: Date = new Date()) {
  if (!(WATCH_SOURCES as readonly string[]).includes(input.source)) {
    throw refuseWatch(
      'WATCH_SOURCE_UNKNOWN',
      `\`source\` ${JSON.stringify(input.source)} is not a source; valid: ${WATCH_SOURCES.join(', ')}.`,
      'source',
    );
  }
  if (!isReadableSource(input.source)) {
    throw refuseWatch(
      'WATCH_SOURCE_NOT_READABLE',
      `core reads \`${input.source}\` nowhere yet, so a watch on it would stay silent forever and read as unwitnessed. Watch one of ${READABLE_WATCH_SOURCES.join(', ')}.`,
      'source',
    );
  }
  assertDeadlineAhead(input.deadline, now);
  await assertCompiles('expectedPattern', input.expectedPattern);
  await assertCompiles('badPattern', input.badPattern);
  const [issue] = await db
    .select({ id: issues.id, projectId: issues.projectId })
    .from(issues)
    .where(eq(issues.id, input.issueId))
    .limit(1);
  if (!issue) throw refuseWatch('WATCH_ISSUE_UNKNOWN', `issue ${input.issueId} does not exist.`);
  const scope = await scopeOf(input.source, input.scope ?? {}, issue.projectId);
  const [row] = await db
    .insert(issueWatches)
    .values({
      issueId: input.issueId,
      criterion: input.criterion ?? null,
      source: input.source as WatchSource,
      scope,
      expectedPattern: input.expectedPattern,
      badPattern: input.badPattern,
      since: input.since ?? now,
      deadline: input.deadline,
      createdBy: input.createdBy,
    })
    .returning();
  return row;
}

/** Every watch on the issue, newest first. */
export async function watchesOf(issueId: string) {
  return db.select().from(issueWatches).where(eq(issueWatches.issueId, issueId));
}

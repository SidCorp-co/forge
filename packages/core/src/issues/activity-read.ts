import { issueUpdatedAsChanges } from '@forge/contracts/field-changes';
import type { ActorAgency } from '@forge/contracts/permissions';
import { and, desc, eq, inArray, like, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { activityLog, issues, projectVariableEvents } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { issueArchiveSide } from './archive.js';

const ACTIVITY_ROW_COLUMNS = {
  id: activityLog.id,
  issueId: activityLog.issueId,
  action: activityLog.action,
  actorType: activityLog.actorType,
  actorAgency: activityLog.actorAgency,
  actorId: activityLog.actorId,
  payload: activityLog.payload,
  createdAt: activityLog.createdAt,
} as const;

export type ActivityRow = {
  id: string;
  /** Null on a variable row: a reveal or copy belongs to the project, not to an issue. */
  issueId: string | null;
  action: string;
  actorType: string;
  actorAgency: ActorAgency;
  actorId: string;
  payload: unknown;
  createdAt: Date;
};

/**
 * ISS-124 amnesty (`.forge/conformance.json` $amnesties, `activity-snapshot-read`): an
 * `issue.updated` row the boot backfill has not converted yet reads as the changes it made. A row
 * that is not the snapshot shape is returned as stored, named in the log, never dropped.
 */
function readable(rows: ActivityRow[]): ActivityRow[] {
  return rows.map((row) => {
    if (row.action !== 'issue.updated') return row;
    try {
      return { ...row, payload: issueUpdatedAsChanges(row.payload) };
    } catch (err) {
      logger.warn(
        { err, activityId: row.id, issueId: row.issueId },
        'activity: a snapshot row cannot be read as changes',
      );
      return row;
    }
  });
}

/** An issue's activity, newest first, older than `before` when given. */
export async function listIssueActivity(
  issueId: string,
  limit: number,
  before: Date | undefined,
): Promise<ActivityRow[]> {
  const conditions = [eq(activityLog.issueId, issueId)];
  if (before) conditions.push(lt(activityLog.createdAt, before));
  const rows = await db
    .select({ ...ACTIVITY_ROW_COLUMNS })
    .from(activityLog)
    .where(and(...conditions))
    .orderBy(desc(activityLog.createdAt))
    .limit(limit);
  return readable(rows as ActivityRow[]);
}

/** The acts of a variable that read its value: each shows in the project's activity, by key and environment, never by value. */
const VALUE_READS = ['revealed', 'copied'] as const;

async function listVariableReads(
  projectId: string,
  limit: number,
  before: Date | undefined,
): Promise<ActivityRow[]> {
  const conditions = [
    eq(projectVariableEvents.projectId, projectId),
    inArray(projectVariableEvents.act, VALUE_READS),
  ];
  if (before) conditions.push(lt(projectVariableEvents.at, before));
  const rows = await db
    .select()
    .from(projectVariableEvents)
    .where(and(...conditions))
    .orderBy(desc(projectVariableEvents.at))
    .limit(limit);
  return rows.map((e) => ({
    id: e.id,
    issueId: null,
    action: `variable.${e.act}`,
    actorType: 'user',
    actorAgency: e.agency === 'agent' ? 'agent' : 'human',
    actorId: e.actorId ?? '',
    payload: { key: e.key, environment: e.environment },
    createdAt: e.at,
  }));
}

/**
 * A project's activity over its live issues, newest first, optionally of one action family. A
 * person's reveal or copy of a variable value (`variable.revealed`, `variable.copied`) is in it
 * beside the issues' rows (ISS-2135).
 */
export async function listProjectActivity(
  projectId: string,
  limit: number,
  before: Date | undefined,
  type: string | undefined,
): Promise<ActivityRow[]> {
  const variableReads =
    type === undefined || type === 'variable'
      ? await listVariableReads(projectId, limit, before)
      : [];
  if (type === 'variable') return variableReads;
  const conditions = [eq(issues.projectId, projectId), ...issueArchiveSide(false)];
  if (before) conditions.push(lt(activityLog.createdAt, before));
  if (type) conditions.push(like(activityLog.action, `${type}.%`));
  const rows = await db
    .select({ ...ACTIVITY_ROW_COLUMNS })
    .from(activityLog)
    .innerJoin(issues, eq(issues.id, activityLog.issueId))
    .where(and(...conditions))
    .orderBy(desc(activityLog.createdAt))
    .limit(limit);
  return [...readable(rows as ActivityRow[]), ...variableReads]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, limit);
}

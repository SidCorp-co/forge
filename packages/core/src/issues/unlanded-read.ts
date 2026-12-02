// The work a project has built that has not landed (ISS-1516): each open issue that holds a branch
// and a head commit and no merge mark, with the step it is at and the result of the checks recorded
// on that head, so a room agent says where a build stands from the record, never from memory.

import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issueCheckRuns } from '../db/schema-issue-check-runs.js';
import { issueWorkState } from '../db/schema-issue-work-state.js';
import { issues } from '../db/schema-issues.js';

/** What the checks recorded on a head say: how many, and how many failed; `none` where none was recorded. */
export interface HeadGate {
  result: 'passed' | 'failed' | 'none';
  recorded: number;
  failed: number;
  /** When the newest was recorded; null where none was. */
  at: string | null;
}

export interface UnlandedWork {
  issueId: string;
  issSeq: number;
  title: string;
  status: string;
  step: string | null;
  stepSince: string | null;
  branch: string;
  head: string;
  gate: HeadGate;
  /** When its work state last moved: how long it has stood. */
  updatedAt: string;
}

/** The statuses a built, not yet landed issue stands in; the runs snapshot reads the same answer. */
export const BUILT_STATUSES = ['in_progress', 'approved'] as const;

/** The project's built, unlanded work, longest-standing first. */
export async function listUnlandedWork(projectId: string): Promise<UnlandedWork[]> {
  const rows = await db
    .select({
      issueId: issues.id,
      issSeq: issues.issSeq,
      title: issues.title,
      status: issues.status,
      step: issueWorkState.step,
      stepStartedAt: issueWorkState.stepStartedAt,
      branch: issueWorkState.branch,
      head: issueWorkState.headSha,
      updatedAt: issueWorkState.updatedAt,
    })
    .from(issues)
    .innerJoin(issueWorkState, eq(issueWorkState.issueId, issues.id))
    .where(
      and(
        eq(issues.projectId, projectId),
        isNull(issues.mergedAt),
        inArray(issues.status, [...BUILT_STATUSES]),
      ),
    )
    .limit(50);
  const built = rows.filter((r) => r.branch !== null && r.head !== null);
  if (built.length === 0) return [];
  const checks = await db
    .select({
      issueId: issueCheckRuns.issueId,
      headSha: issueCheckRuns.headSha,
      result: issueCheckRuns.result,
      createdAt: issueCheckRuns.createdAt,
    })
    .from(issueCheckRuns)
    .where(
      inArray(
        issueCheckRuns.issueId,
        built.map((r) => r.issueId),
      ),
    )
    .orderBy(desc(issueCheckRuns.createdAt));
  return built
    .map((r) => {
      const own = checks.filter((c) => c.issueId === r.issueId && c.headSha === r.head);
      const failed = own.filter((c) => c.result === 'fail').length;
      const gate: HeadGate = {
        result: own.length === 0 ? 'none' : failed > 0 ? 'failed' : 'passed',
        recorded: own.length,
        failed,
        at: own[0]?.createdAt.toISOString() ?? null,
      };
      return {
        issueId: r.issueId,
        issSeq: r.issSeq,
        title: r.title,
        status: r.status,
        step: r.step,
        stepSince: r.stepStartedAt?.toISOString() ?? null,
        branch: r.branch as string,
        head: r.head as string,
        gate,
        updatedAt: r.updatedAt.toISOString(),
      };
    })
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
}

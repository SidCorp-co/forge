import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../../src/db/client.js';
import type { IssueStatus } from '../../src/db/schema.js';
import {
  accountActor,
  draftMissingReleaseNotes,
  transitionIssueStatus,
} from '../../src/issues/index.js';
import { isRefusal } from '../../src/lib/refusal.js';
import { rows } from './factories.js';

/**
 * A release claiming one issue and moving it to `awaiting_release`, the only mover there is
 * (REQ-137 BC-2). Answers as the transition route would, so a guard's refusal reads the same.
 */
// biome-ignore lint/suspicious/noExplicitAny: one answer read through every suite's own reply type
export async function releaseMove(issueId: string): Promise<any> {
  const [row] = await rows<{
    projectId: string;
    status: IssueStatus;
    reopenCount: number;
    creator: string;
  }>(sql`
    SELECT i.project_id AS "projectId", i.status, i.reopen_count AS "reopenCount",
           p.created_by AS creator
      FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = ${issueId}`);
  if (!row) throw new Error(`no issue ${issueId}`);
  const runId = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at)
    VALUES (${runId}, ${row.projectId}, 'system', 'running', now())`);
  await db.execute(sql`UPDATE issues SET release_batch_run_id = ${runId} WHERE id = ${issueId}`);
  await draftMissingReleaseNotes(row.projectId, [issueId]);
  try {
    await transitionIssueStatus(
      { id: issueId, projectId: row.projectId, status: row.status, reopenCount: row.reopenCount },
      'awaiting_release',
      await accountActor(row.creator),
      { release: { runId } },
    );
    const answer = { id: issueId, status: 'awaiting_release' };
    return { status: 200, body: answer, json: answer, headers: new Headers() };
  } catch (err) {
    if (!isRefusal(err)) throw err;
    const code = err.refusals[0]?.code;
    const answer = { code, error: { code, refusals: err.refusals } };
    return { status: 422, body: answer, json: answer, headers: new Headers() };
  } finally {
    await db.execute(sql`UPDATE issues SET release_batch_run_id = NULL WHERE id = ${issueId}`);
    await db.execute(sql`DELETE FROM pipeline_runs WHERE id = ${runId}`);
  }
}

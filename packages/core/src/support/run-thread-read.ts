// A declared run reads the room posts, pictures and files its leased issue links, and no other (ISS-2402 c15, FB-1861).

import { RUN_CONTEXT_RUN_HEADER } from '@forge/contracts/run-context';
import { sql } from 'drizzle-orm';
import type { Context } from 'hono';
import { currentPatScope } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import { liveIssueLeasesSql } from '../db/schema-issue-leases.js';
import { declaredRunOfCall } from '../devices/index.js';
import type { AuthVars } from '../middleware/auth.js';

const RUN_READ =
  /^\/api\/projects\/[^/]+\/support\/master-posts\/threads\/([A-Za-z0-9_-]{1,64})(?:\/(?:images|files))?$/;
const MESSAGE = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether this is a run's read of a linked thread; a string says why a run's read is not admitted. */
export async function runThreadRead(
  c: Context<{ Variables: AuthVars }>,
  projectId: string,
): Promise<boolean | string> {
  const thread = c.req.method === 'GET' ? RUN_READ.exec(c.req.path)?.[1] : undefined;
  const asked = c.req.header(RUN_CONTEXT_RUN_HEADER)?.trim();
  const deviceId = c.get('patDeviceId') ?? null;
  if (!thread || !asked || !deviceId) return false;
  const reach = {
    deviceId,
    boundProjectId: null,
    projectIds: currentPatScope()?.projectIds ?? null,
  };
  const run = await declaredRunOfCall(reach, asked);
  if (run.kind !== 'run' || run.projectId !== projectId) return false;
  const message = new URL(c.req.url).searchParams.get('message');
  const cited = [thread, ...(message && MESSAGE.test(message) ? [message] : [])];
  if (await leasedIssueLinks(projectId, run.sessionId, thread, cited)) return true;
  return `run ${asked} holds the lease of no issue that links thread ${thread}: an issue links a thread a promise or a feedback of it was taken in, or whose id (or the message's) its description, or a comment written before this run was declared, names.`;
}

async function leasedIssueLinks(
  projectId: string,
  sessionId: string,
  thread: string,
  cited: readonly string[],
): Promise<boolean> {
  const named = `(^|[^A-Za-z0-9_-])(${cited.join('|')})($|[^A-Za-z0-9_-])`;
  const rows = (await db.execute(sql`
    SELECT 1
      FROM ${liveIssueLeasesSql()} l
      JOIN issues i ON i.project_id = l.project_id AND 'ISS-' || i.iss_seq = l.issue_key
      JOIN agent_sessions s ON s.id = l.session_id
     WHERE l.session_id = ${sessionId} AND l.project_id = ${projectId}
       AND (
         i.description ~ ${named}
         OR EXISTS (SELECT 1 FROM comments k
                     WHERE k.issue_id = i.id AND k.created_at < s.created_at AND k.body ~ ${named})
         OR EXISTS (SELECT 1 FROM support_promises p WHERE p.issue_id = i.id AND p.thread = ${thread})
         OR EXISTS (SELECT 1 FROM support_actions a
                      JOIN feedback f ON f.id = a.feedback_id
                     WHERE a.thread = ${thread} AND a.project_id = ${projectId}
                       AND (f.issue_id = i.id OR EXISTS (
                             SELECT 1 FROM feedback_route_issues r
                              WHERE r.feedback_id = f.id AND r.issue_id = i.id)))
       )
     LIMIT 1
  `)) as unknown as unknown[];
  return rows.length > 0;
}

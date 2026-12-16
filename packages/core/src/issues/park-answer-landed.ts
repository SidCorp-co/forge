/**
 * A park whose owed answer may already be on the record (REQ-130 BC-3): an issue parked at
 * `needs_info` on an open question, with a comment written after it was parked. The owner ruled in
 * the issue's thread, or an agent relayed a room ruling there, and the question is still open, so the
 * park stands over an answer already given (adminhub-api ISS-300 sat a day so).
 *
 * Core answers nothing for anyone: whether a comment settles the question is a reading, and the
 * answer is an act with a reason (`POST /api/questions/:id/answer`, which returns the park to the
 * status it left, `pipeline/answer-resume.ts`). This read names the park and what was said since, and
 * the master's owed line (`masters/owed-parks.ts`) teaches the act.
 */

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { activeIssuePrefix } from './issue-prefix-read.js';

/** A comment inside this window of the park's own move is the park's reason, not an answer to it. */
const PARK_REASON_WINDOW_SECONDS = 30;

export interface ParkAnswerLanded {
  issueId: string;
  key: string;
  /** The open questions the park waits on, oldest first. */
  questionIds: string[];
  /** ISO 8601: when the issue was parked. */
  parkedAt: string;
  /** ISO 8601 of the newest comment since; a new one is new for the master. */
  lastCommentAt: string;
  comments: number;
}

type Row = {
  id: string;
  iss_seq: number;
  parked_at: Date | string;
  last_at: Date | string;
  n: number;
  question_ids: string[];
};

export async function parksAnsweredByComment(projectId: string): Promise<ParkAnswerLanded[]> {
  const rows = (await db.execute(sql`
    SELECT i.id, i.iss_seq, p.parked_at, c.last_at, c.n,
           ARRAY(SELECT q.id::text FROM agent_questions q
                  WHERE q.issue_id = i.id AND q.status = 'open' ORDER BY q.created_at) AS question_ids
      FROM issues i
      CROSS JOIN LATERAL (SELECT max(k.created_at) AS parked_at FROM kernel_transitions k
                           WHERE k.entity = 'issue' AND k.entity_id = i.id
                             AND k.to_status = 'needs_info') p
      CROSS JOIN LATERAL (SELECT max(m.created_at) AS last_at, count(*)::int AS n FROM comments m
                           WHERE m.issue_id = i.id
                             AND m.created_at > p.parked_at + make_interval(secs => ${PARK_REASON_WINDOW_SECONDS})) c
     WHERE i.project_id = ${projectId}::uuid
       AND i.status = 'needs_info'
       AND i.archived_at IS NULL
       AND p.parked_at IS NOT NULL
       AND c.n > 0
       AND EXISTS (SELECT 1 FROM agent_questions q WHERE q.issue_id = i.id AND q.status = 'open')
     ORDER BY c.last_at, i.id
  `)) as unknown as Row[];
  if (rows.length === 0) return [];
  const prefix = await activeIssuePrefix(projectId);
  return rows.map((r) => ({
    issueId: r.id,
    key: formatIssueRef(prefix, r.iss_seq),
    questionIds: r.question_ids,
    parkedAt: new Date(r.parked_at).toISOString(),
    lastCommentAt: new Date(r.last_at).toISOString(),
    comments: r.n,
  }));
}

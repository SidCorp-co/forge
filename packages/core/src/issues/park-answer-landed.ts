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

import { type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { activeIssuePrefix } from './issue-prefix-read.js';
import { parkSinceSql } from './park-since.js';
import { reasonedDecisionsOn } from './record-events/decision-read.js';
import { heldByDecision } from './stale.js';

/** A comment inside this window of the park's own move is the park's reason, not an answer to it. */
const PARK_REASON_WINDOW_SECONDS = 30;

const BY_ITS_MASTER_IN_A_PASS = sql`EXISTS (
  SELECT 1 FROM master_passes mp JOIN agent_sessions ms ON ms.id = mp.master_session_id
   WHERE mp.project_id = i.project_id AND ms.device_id = m.author_device_id
     AND m.created_at >= mp.started_at AND (mp.ended_at IS NULL OR m.created_at <= mp.ended_at))`;

/**
 * FB-1605: a person's comment always may bring the answer; an agent's only while no finished pass has
 * read it, it is not its master's own pass note, and it came after the question it would answer.
 */
const mayAnswer = (asked: SQL) => sql`(
  (m.author_device_id IS NULL AND EXISTS (SELECT 1 FROM users u WHERE u.id = m.author_id AND u.kind = 'human'))
  OR (NOT ${BY_ITS_MASTER_IN_A_PASS}
      AND m.created_at > COALESCE((SELECT max(mp.started_at) FROM master_passes mp
                                    WHERE mp.project_id = i.project_id AND mp.ended_at IS NOT NULL), 'epoch'::timestamptz)
      AND m.created_at > COALESCE(${asked}, 'epoch'::timestamptz)))`;
const OPEN_ASKED = sql`(SELECT min(q.created_at) FROM agent_questions q WHERE q.issue_id = i.id AND q.status = 'open')`;

const KEPT_AT = sql`(SELECT max((q.steps -> -1 -> 'kept' ->> 'at')::timestamptz) FROM agent_questions q
  WHERE q.issue_id = i.id AND q.status = 'open')`;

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
  /** True where the question was answered `stillWaits` and the comment came after: the park has no open question. */
  held: boolean;
}

type Row = {
  id: string;
  iss_seq: number;
  parked_at: Date | string;
  last_at: Date | string;
  n: number;
  question_ids: string[];
  held?: boolean;
};

export async function parksAnsweredByComment(
  projectId: string,
  now: Date = new Date(),
): Promise<ParkAnswerLanded[]> {
  const open = (await db.execute(sql`
    SELECT i.id, i.iss_seq, p.parked_at, c.last_at, c.n, false AS held,
           ARRAY(SELECT q.id::text FROM agent_questions q
                  WHERE q.issue_id = i.id AND q.status = 'open' ORDER BY q.created_at) AS question_ids
      FROM issues i
      CROSS JOIN LATERAL (SELECT max(k.created_at) AS parked_at FROM kernel_transitions k
                           WHERE k.entity = 'issue' AND k.entity_id = i.id
                             AND k.to_status = 'needs_info') p
      CROSS JOIN LATERAL (SELECT max(m.created_at) AS last_at, count(*)::int AS n FROM comments m
                           WHERE m.issue_id = i.id AND ${mayAnswer(OPEN_ASKED)}
                             AND m.created_at > GREATEST(p.parked_at, ${KEPT_AT}) + make_interval(secs => ${PARK_REASON_WINDOW_SECONDS})) c
     WHERE i.project_id = ${projectId}::uuid
       AND i.status = 'needs_info'
       AND i.archived_at IS NULL
       AND p.parked_at IS NOT NULL
       AND c.n > 0
       AND EXISTS (SELECT 1 FROM agent_questions q WHERE q.issue_id = i.id AND q.status = 'open')
  `)) as unknown as Row[];
  // a park kept by `stillWaits` has no open question, so a comment saying its condition is met
  // would otherwise never reach anyone: it is read from the newest answer that kept it parked
  const held = (await db.execute(sql`
    SELECT i.id, i.iss_seq, p.parked_at, c.last_at, c.n, true AS held, ARRAY[a.id::text] AS question_ids
      FROM issues i
      CROSS JOIN LATERAL (SELECT ${parkSinceSql(sql`i.id`)} AS parked_at) p
      CROSS JOIN LATERAL (SELECT q.id, (q.steps -> -1 ->> 'answeredAt')::timestamptz AS answered_at
                            FROM agent_questions q
                           WHERE q.issue_id = i.id AND q.status = 'answered'
                             AND q.steps -> -1 -> 'hold' IS NOT NULL
                             AND (q.steps -> -1 ->> 'answeredAt')::timestamptz > p.parked_at
                           ORDER BY (q.steps -> -1 ->> 'answeredAt')::timestamptz DESC LIMIT 1) a
      CROSS JOIN LATERAL (SELECT max(m.created_at) AS last_at, count(*)::int AS n FROM comments m
                           WHERE m.issue_id = i.id AND ${mayAnswer(sql`a.answered_at`)}
                             AND m.created_at > a.answered_at + make_interval(secs => ${PARK_REASON_WINDOW_SECONDS})) c
     WHERE i.project_id = ${projectId}::uuid
       AND i.status = 'needs_info'
       AND i.archived_at IS NULL
       AND c.n > 0
       AND NOT EXISTS (SELECT 1 FROM agent_questions q WHERE q.issue_id = i.id AND q.status = 'open')
  `)) as unknown as Row[];
  const all = [...open, ...held];
  if (all.length === 0) return [];
  // a dated decision (`until`) is its master's own hold: the park stays parked until that date
  const dated = heldByDecision(await reasonedDecisionsOn(all.map((r) => r.id)), now);
  const rows = all
    .filter((r) => !dated.has(r.id))
    .sort((a, b) => +new Date(a.last_at) - +new Date(b.last_at) || a.id.localeCompare(b.id));
  if (rows.length === 0) return [];
  const prefix = await activeIssuePrefix(projectId);
  return rows.map((r) => ({
    issueId: r.id,
    key: formatIssueRef(prefix, r.iss_seq),
    questionIds: r.question_ids,
    parkedAt: new Date(r.parked_at).toISOString(),
    lastCommentAt: new Date(r.last_at).toISOString(),
    comments: r.n,
    held: r.held === true,
  }));
}

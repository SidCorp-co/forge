// The issues a run's row is named by, and each one's parent (ISS-2094 criterion 16): the issue its
// work is part of, folded into, or carried under. Read inside the statement that reads the issue, so
// naming a page of runs is one read however many issues it holds.

import type { RunWorkIssue } from '@forge/contracts/run-work';
import { type SQL, sql } from 'drizzle-orm';
import { formatIssueRef, LEGACY_ISSUE_PREFIX } from './issue-ref.js';

const KEY = '([a-z][a-z0-9]{1,5}-[0-9]{1,9})(?![0-9])';
/** A comment line that moves the issue's work to another, as a merge of issues writes it. */
const CARRIED_LINE = `(?in)^(?:folded into|carried under) ${KEY}`;
/** How far into a comment that line is looked for: it opens the comment, and a thread's bodies run long. */
const CARRIED_WITHIN = 200;
/** What a drop says it was dropped into: `Folded into ISS-9`, `Duplicate of ISS-9`, `DUPLICATE: ISS-9`. */
const DROPPED_INTO = `(?i)\\m(?:folded into|carried under|duplicate(?: of)?:?) ${KEY}`;

/**
 * The parent of `issue` (an `issues` row's alias) as `{ seq, title }`, or null where nothing names
 * one: a live parent link first, then what its drop was folded into, then the newest comment line
 * that carries it. A key under a prefix the project does not hold names another project's issue, so
 * it is no parent here.
 */
export function issueParentSql(issue: SQL): SQL {
  const seqIn = (text: SQL, pattern: string) => sql`(
    SELECT CASE WHEN upper(split_part(m.k, '-', 1)) IN (${LEGACY_ISSUE_PREFIX}, pj.issue_prefix)
                THEN split_part(m.k, '-', 2)::int END
      FROM (SELECT substring(${text} FROM ${pattern}::text) AS k) m, projects pj
     WHERE pj.id = ${issue}.project_id)`;
  const opening = sql`left(c.body, ${CARRIED_WITHIN}::int)`;
  return sql`(
    SELECT jsonb_build_object('seq', parent.iss_seq, 'title', parent.title)
      FROM issues parent
     WHERE parent.project_id = ${issue}.project_id AND parent.id <> ${issue}.id
       AND parent.iss_seq = COALESCE(
         (SELECT up.iss_seq FROM issue_dependencies d JOIN issues up ON up.id = d.from_issue_id
           WHERE d.project_id = ${issue}.project_id AND d.to_issue_id = ${issue}.id
             AND d.kind IN ('parent', 'decomposes')
             AND (d.valid_until IS NULL OR d.valid_until > now())
           ORDER BY d.created_at DESC LIMIT 1),
         CASE WHEN ${issue}.status = 'dropped' THEN
           (SELECT ${seqIn(sql`kt.reason`, DROPPED_INTO)} FROM kernel_transitions kt
             WHERE kt.entity = 'issue' AND kt.entity_id = ${issue}.id AND kt.to_status = 'dropped'
             ORDER BY kt.created_at DESC LIMIT 1) END,
         (SELECT ${seqIn(opening, CARRIED_LINE)} FROM comments c
           WHERE c.issue_id = ${issue}.id AND ${opening} ~ ${CARRIED_LINE}
           ORDER BY c.created_at DESC LIMIT 1)))`;
}

interface WorkRow {
  iss_seq: unknown;
  title: unknown;
  parent?: unknown;
}

/** A read issue row as the run's row names it, its key and its parent's under the project's prefix. */
export function runWorkIssue(prefix: string | null, row: WorkRow): RunWorkIssue {
  const parent = row.parent as { seq: number; title: string } | null | undefined;
  return {
    key: formatIssueRef(prefix, Number(row.iss_seq)),
    title: String(row.title),
    parent: parent
      ? { key: formatIssueRef(prefix, Number(parent.seq)), title: parent.title }
      : null,
  };
}

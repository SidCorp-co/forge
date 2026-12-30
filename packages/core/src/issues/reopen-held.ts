// A reopened issue whose remaining work is another's (ISS-2093 c13): a person owes it an answer, or
// its fix round landed since the reopen and every live criterion stands on a pass, so only its
// release is left. Neither is work a master may take, so the admissible list
// (`devices/admissible.ts`) withholds it, and with it the idle sweep that reads that list.

import { type SQL, sql } from 'drizzle-orm';
import { landedSql, mergeSinceLastReopenSql } from './host-landing.js';
import { holdsOpenHumanQuestion } from './ports.js';

/** Whether issue row `i` has a live criterion, and none stands on a latest verdict other than a pass. */
const everyCriterionPassesSql = (i: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM issue_criteria c WHERE c.issue_id = ${i}.id AND c.retired_at IS NULL
) AND NOT EXISTS (
  SELECT 1 FROM issue_criteria c
   WHERE c.issue_id = ${i}.id AND c.retired_at IS NULL
     AND coalesce((SELECT v.verdict FROM criterion_verdicts v
                    WHERE v.criterion_id = c.id
                    ORDER BY v.created_at DESC, v.id DESC LIMIT 1), '') <> 'pass')`;

/** Whether issue row `i` is a `reopen` that waits on a person's answer or on its release alone. */
export const reopenHeldOnOthersSql = (i: SQL): SQL => sql`(${i}.status = 'reopen' AND (
  ${holdsOpenHumanQuestion(sql`${i}.id`)}
  OR (${landedSql(i)} AND ${mergeSinceLastReopenSql(i)} AND ${everyCriterionPassesSql(i)})))`;

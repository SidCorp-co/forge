// A reopened issue whose remaining work is another's (ISS-2093 c13, ISS-2276 c88): a person owes it an
// answer, or its fix round landed since the reopen and every live criterion stands on a pass or is
// recorded judged after the release, so only its release is left. Neither is work a master may take,
// so the admissible list (`devices/admissible.ts`) withholds it, and with it the idle sweep. A pass
// stands as the close reads it (`reopen-standing.ts:standsAcrossReopenSql`, c35): one recorded at or
// before the reopen is stale once the round lands, so that issue stays work to take.

import { AFTER_RELEASE_FIELD, recordAction } from '@forge/contracts/record-events';
import { type SQL, sql } from 'drizzle-orm';
import { landedSql, mergeSinceLastReopenSql } from './host-landing.js';
import { holdsOpenHumanQuestion } from './ports.js';
import { notWithdrawnSql } from './record-events/withdrawn.js';
import { standsAcrossReopenSql } from './reopen-standing.js';

/** Whether criterion row `c` is one a standing decision of its issue records as judged after the release (ISS-1837). */
const judgedAfterReleaseSql = (c: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM activity_log, jsonb_array_elements(CASE
           WHEN jsonb_typeof(activity_log.payload -> 'fields') = 'array'
           THEN activity_log.payload -> 'fields' ELSE '[]'::jsonb END) f
   WHERE activity_log.issue_id = ${c}.issue_id
     AND activity_log.action = ${recordAction('decision')}
     AND f ->> 'key' = ${AFTER_RELEASE_FIELD}
     AND ${c}.n::text IN (SELECT btrim(x) FROM unnest(string_to_array(f ->> 'value', ',')) x)
     AND ${notWithdrawnSql})`;

/** Whether issue row `i` has a live criterion, and each stands on a latest verdict that is a pass standing across its reopen or is judged after the release. */
const everyCriterionPassesSql = (i: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM issue_criteria c WHERE c.issue_id = ${i}.id AND c.retired_at IS NULL
) AND NOT EXISTS (
  SELECT 1 FROM issue_criteria c
   WHERE c.issue_id = ${i}.id AND c.retired_at IS NULL
     AND NOT coalesce((SELECT v.verdict = 'pass' AND ${standsAcrossReopenSql(i, sql`v.created_at`)}
                     FROM criterion_verdicts v
                    WHERE v.criterion_id = c.id
                    ORDER BY v.created_at DESC, v.id DESC LIMIT 1), false)
     AND NOT ${judgedAfterReleaseSql(sql`c`)})`;

/** Whether issue row `i` is a `reopen` that waits on a person's answer or on its release alone. */
export const reopenHeldOnOthersSql = (i: SQL): SQL => sql`(${i}.status = 'reopen' AND (
  ${holdsOpenHumanQuestion(sql`${i}.id`)}
  OR (${landedSql(i)} AND ${mergeSinceLastReopenSql(i)} AND ${everyCriterionPassesSql(i)})))`;

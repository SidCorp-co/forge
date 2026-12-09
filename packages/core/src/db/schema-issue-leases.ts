/**
 * Who is working one issue, as a row a constraint can refuse (ISS-1109). The
 * primary key refuses a second taker, which no jsonb array element can;
 * `runIssues` remains the run's membership and says nothing about holders. The
 * holder is three foreign keys, so only a real session on a real box fits.
 */

import { TERMINAL_PIPELINE_RUN_STATUSES } from '@forge/contracts/run-machine';
import { relations, type SQL, sql } from 'drizzle-orm';
import { index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { agentSessions } from './schema-agent-sessions.js';
import { devices } from './schema-devices.js';
import { pipelineRuns } from './schema-pipeline.js';
import { projects } from './schema-projects.js';
import { terminalAgentSessionStatuses } from './session-vocabulary.js';

export const issueLeases = pgTable(
  'issue_leases',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** The canonical `ISS-<seq>` key, never the project's own prefix (ISS-992). */
    issueKey: text('issue_key').notNull(),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => agentSessions.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => pipelineRuns.id, { onDelete: 'cascade' }),
    acquiredAt: timestamp('acquired_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.projectId, t.issueKey] }),
    bySession: index('issue_leases_session_idx').on(t.sessionId),
    byDevice: index('issue_leases_device_idx').on(t.deviceId),
  }),
);

export const issueLeasesRelations = relations(issueLeases, ({ one }) => ({
  project: one(projects, { fields: [issueLeases.projectId], references: [projects.id] }),
  device: one(devices, { fields: [issueLeases.deviceId], references: [devices.id] }),
  session: one(agentSessions, {
    fields: [issueLeases.sessionId],
    references: [agentSessions.id],
  }),
  run: one(pipelineRuns, { fields: [issueLeases.runId], references: [pipelineRuns.id] }),
}));

/**
 * The leases a run session that has not ended holds: held-ness, the row AND a live session AND a live run
 * (`docs/modules/issues/issue-lease.md`). Every reader of "is this issue held" selects from this one
 * relation, the lease module and the design scope alike, so the two cannot disagree about a holder.
 */
export function liveIssueLeasesSql(): SQL {
  const terminal = sql.join(
    terminalAgentSessionStatuses.map((s) => sql`${s}`),
    sql`, `,
  );
  // A run that ended holds nothing even where its session never reached a terminal status: a
  // recovery or a close that ends the run does not always end the session (ISS-1706).
  const terminalRun = sql.join(
    TERMINAL_PIPELINE_RUN_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  );
  return sql`(
    SELECT l.project_id, l.issue_key, l.device_id, l.session_id, l.run_id, l.acquired_at
      FROM issue_leases l
      JOIN agent_sessions ls ON ls.id = l.session_id
      JOIN pipeline_runs lr ON lr.id = l.run_id
     WHERE ls.status NOT IN (${terminal})
       AND lr.status NOT IN (${terminalRun})
  )`;
}

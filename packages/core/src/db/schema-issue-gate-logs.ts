import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { issues, users } from './schema.js';

// The landing gate's log, posted by the run that ran it (REQ-137 BC-5, ISS-1993;
// `issues/gate-log.ts`). Core reads the log's last non-empty line, `GATE_EXIT=<code>`, and keeps the
// code beside the commit the gate ran at; the merge mark asks for a row whose code is 0 at the landed
// commit. `log_tail` is the end of the log (the part that says how the gate ended), never the whole
// of it. Insert-only: a later gate run is another row, and the mark reads the newest at its commit.
export const issueGateLogs = pgTable(
  'issue_gate_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    headSha: text('head_sha').notNull(),
    exitCode: integer('exit_code').notNull(),
    logTail: text('log_tail').notNull(),
    runSessionId: uuid('run_session_id'),
    recordedBy: uuid('recorded_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    recordedAgency: text('recorded_agency', { enum: ['human', 'agent'] }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    issueIdx: index('issue_gate_logs_issue_idx').on(t.issueId, t.headSha),
    headChk: check('issue_gate_logs_head_chk', sql`${t.headSha} ~ '^[0-9a-f]{40}$'`),
    exitChk: check('issue_gate_logs_exit_chk', sql`${t.exitCode} >= 0`),
  }),
);

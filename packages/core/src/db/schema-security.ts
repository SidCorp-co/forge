import { FINDING_STATES, IOC_KINDS, SECURITY_CHECKS } from '@forge/contracts/security';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { projects } from './schema-projects.js';

const inList = (values: readonly string[]) =>
  sql.raw(values.map((v) => `'${v}'`).join(', '));

/**
 * A security finding a check's script reported (REQ-149 BC-6, ISS-2147): one row per fingerprint of a
 * project's check. A report that names a fingerprint not on the table inserts it `new` and wakes; a
 * fingerprint already here only moves `last_seen_at`, and an acknowledged one stays acknowledged.
 */
export const securityFindings = pgTable(
  'security_findings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    check: text('check').notNull(),
    fingerprint: text('fingerprint').notNull(),
    summary: text('summary').notNull(),
    state: text('state').notNull().default('new'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    acknowledgedBy: uuid('acknowledged_by').references(() => users.id, { onDelete: 'restrict' }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
  },
  (t) => ({
    fingerprintUq: uniqueIndex('security_findings_fingerprint_uq').on(
      t.projectId,
      t.check,
      t.fingerprint,
    ),
    projectIdx: index('security_findings_project_idx').on(t.projectId, t.state, t.lastSeenAt),
    checkChk: check('security_findings_check_chk', sql`${t.check} in (${inList(SECURITY_CHECKS)})`),
    stateChk: check('security_findings_state_chk', sql`${t.state} in (${inList(FINDING_STATES)})`),
    ackChk: check(
      'security_findings_ack_chk',
      sql`(${t.state} = 'acknowledged') = (${t.acknowledgedAt} is not null and ${t.acknowledgedBy} is not null)`,
    ),
  }),
);

/** The Forge-level indicator list (REQ-149 BC-4): a net or a user agent, and where it is one. */
export const securityIocs = pgTable(
  'security_iocs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    value: text('value').notNull(),
    scopes: text('scopes').array().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    valueUq: uniqueIndex('security_iocs_value_uq').on(t.kind, t.value),
    kindChk: check('security_iocs_kind_chk', sql`${t.kind} in (${inList(IOC_KINDS)})`),
    netChk: check(
      'security_iocs_net_chk',
      sql`${t.kind} <> 'net' or ${t.value}::cidr is not null`,
    ),
    scopesChk: check(
      'security_iocs_scopes_chk',
      sql`cardinality(${t.scopes}) > 0 and ${t.scopes} <@ array['ssh','log']::text[]`,
    ),
  }),
);

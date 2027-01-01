import type { SecretRequest } from '@forge/contracts/secret-slots';
import {
  VARIABLE_ASK_KINDS,
  VARIABLE_EVENT_ACTS,
  VARIABLE_PROPOSAL_ACTS,
  VARIABLE_PROPOSAL_STATUSES,
} from '@forge/contracts/variables';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { issues } from './schema-issues.js';
import { projectSecrets } from './schema-project-config.js';
import { projects } from './schema-projects.js';

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/** The `project_secrets` scope a variable's value lives under: one store of secret values (REQ-80). */
export const VARIABLE_SECRET_SCOPE = 'var';

export const NAMED_SECRET_KEY_PREFIX = 'secret://';

/**
 * A project's environment variable (REQ-80 BC-1, BC-2): a key at a scope (every environment, or one
 * the project document declares), its secret and protected flags. Its value is never here: it is the
 * `project_secrets` row `(project_id, 'var', secret_name)`, encrypted by the same vault, and the
 * fingerprint is a keyed digest of it. An entry a room agent asked for and nobody filled yet holds no
 * value: its fingerprint is null and `requested` names the asks waiting on it (ISS-2411); a fill moves
 * the same entry to set, and the asks clear once their threads are told.
 */
export const projectVariables = pgTable(
  'project_variables',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    environment: text('environment'),
    secret: boolean('secret').notNull(),
    protected: boolean('protected').notNull(),
    secretScope: text('secret_scope').notNull().default(VARIABLE_SECRET_SCOPE),
    secretName: text('secret_name').notNull(),
    fingerprint: text('fingerprint'),
    /** The value's name while it holds one: the value FK reads it, so a requested entry needs no value row. */
    valueName: text('value_name').generatedAlwaysAs(
      sql`CASE WHEN fingerprint IS NOT NULL THEN secret_name END`,
    ),
    requested: jsonb('requested').$type<SecretRequest>(),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    keyScopeUq: uniqueIndex('project_variables_key_scope_uq').on(
      t.projectId,
      t.key,
      sql`coalesce(${t.environment}, '')`,
    ),
    value: foreignKey({
      name: 'project_variables_value_fk',
      columns: [t.projectId, t.secretScope, t.valueName],
      foreignColumns: [projectSecrets.projectId, projectSecrets.scope, projectSecrets.name],
    }),
    valueUq: uniqueIndex('project_variables_value_uq').on(t.projectId, t.secretScope, t.secretName),
    keyChk: check(
      'project_variables_key_chk',
      sql`${t.key} ~ '^[A-Za-z_][A-Za-z0-9_]{0,254}$' OR (${t.secretScope} <> 'var' AND ${t.key} = 'secret://' || ${t.secretScope} || '/' || ${t.secretName})`,
    ),
    scopeChk: check(
      'project_variables_secret_scope_chk',
      sql`${t.secretScope} = 'var' OR (${t.secret} AND ${t.environment} IS NULL AND ${t.protected} = false)`,
    ),
    versionChk: check('project_variables_version_chk', sql`${t.version} >= 1`),
    requestedChk: check(
      'project_variables_requested_chk',
      sql`${t.fingerprint} IS NOT NULL OR ${t.requested} IS NOT NULL`,
    ),
    requestedIdx: index('project_variables_requested_idx')
      .using('gin', t.requested)
      .where(sql`requested IS NOT NULL`),
  }),
);

/**
 * A plain change an agent proposed on an issue (REQ-80 BC-6): it takes effect only when a holder of
 * env.manage approves it; a sensitive value is never proposed (ISS-2359). A proposed value is held in the same store as a variable's, under its own
 * `secret_name`, and destroyed when the proposal is decided.
 */
export const projectVariableProposals = pgTable(
  'project_variable_proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    issueId: uuid('issue_id').references(() => issues.id, { onDelete: 'cascade' }),
    askedKind: text('asked_kind', { enum: VARIABLE_ASK_KINDS }),
    askedRef: uuid('asked_ref'),
    askedBy: uuid('asked_by').references(() => users.id, { onDelete: 'set null' }),
    act: text('act', { enum: VARIABLE_PROPOSAL_ACTS }).notNull(),
    key: text('key').notNull(),
    environment: text('environment'),
    secret: boolean('secret'),
    protected: boolean('protected'),
    secretName: text('secret_name'),
    fingerprint: text('fingerprint'),
    status: text('status', { enum: VARIABLE_PROPOSAL_STATUSES }).notNull().default('proposed'),
    reason: text('reason').notNull(),
    proposedBy: uuid('proposed_by').references(() => users.id, { onDelete: 'set null' }),
    decidedBy: uuid('decided_by').references(() => users.id, { onDelete: 'set null' }),
    decisionReason: text('decision_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => ({
    projectIdx: index('project_variable_proposals_project_idx').on(t.projectId, t.createdAt),
    actChk: check(
      'project_variable_proposals_act_chk',
      sql`${t.act} IN (${inList(VARIABLE_PROPOSAL_ACTS)})`,
    ),
    statusChk: check(
      'project_variable_proposals_status_chk',
      sql`${t.status} IN (${inList(VARIABLE_PROPOSAL_STATUSES)})`,
    ),
    decidedChk: check(
      'project_variable_proposals_decided_chk',
      sql`(${t.status} = 'proposed') = (${t.decidedAt} IS NULL)`,
    ),
    askedChk: check(
      'project_variable_proposals_asked_chk',
      sql`(${t.askedKind} IS NULL) = (${t.askedRef} IS NULL) AND (${t.askedKind} IS NULL OR ${t.askedKind} IN (${inList(VARIABLE_ASK_KINDS)}))`,
    ),
    anchorChk: check(
      'project_variable_proposals_anchor_chk',
      sql`${t.issueId} IS NOT NULL OR ${t.askedRef} IS NOT NULL`,
    ),
  }),
);

/** Every act on a variable (REQ-80 BC-2): who, which credential, when, key, scope, fingerprints; never a value. */
export const projectVariableEvents = pgTable(
  'project_variable_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    variableId: uuid('variable_id'),
    act: text('act', { enum: VARIABLE_EVENT_ACTS }).notNull(),
    key: text('key').notNull(),
    environment: text('environment'),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    actorTokenId: uuid('actor_token_id'),
    agency: text('agency'),
    oldFingerprint: text('old_fingerprint'),
    newFingerprint: text('new_fingerprint'),
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectIdx: index('project_variable_events_project_idx').on(t.projectId, t.at),
    actChk: check(
      'project_variable_events_act_chk',
      sql`${t.act} IN (${inList(VARIABLE_EVENT_ACTS)})`,
    ),
    agencyChk: check(
      'project_variable_events_agency_chk',
      sql`${t.agency} IS NULL OR ${t.agency} IN ('human', 'agent')`,
    ),
  }),
);

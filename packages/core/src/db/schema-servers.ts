import {
  SERVER_ACCESS_ACTIONS,
  SERVER_ACCESS_KINDS,
  SERVER_ACCESS_STATES,
  SERVER_APPROVAL_ACTIONS,
  SERVER_COMMAND_MODES,
  SERVER_COMMAND_STATES,
  SERVER_ENVIRONMENTS,
  SERVER_K8S_MODES,
  SERVER_KINDS,
  SERVER_READ_ACTIONS,
  SERVER_SESSION_ENTRY_KINDS,
  SERVER_SESSION_LINE_KINDS,
  SERVER_SESSION_LINE_STATES,
  SERVER_SESSION_STATES,
  SERVER_WRITE_ACTIONS,
} from '@forge/contracts/servers';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { projects } from './schema-projects.js';

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/**
 * A machine a project owns (ISS-1847, REQ-126): the one source of what servers exist, which project
 * and environment each belongs to, and who holds it. A row carries no secret and no address a key
 * could open: the key lives on the infra agent's host, so a read of this table leaks nothing to run
 * a command with.
 */
export const servers = pgTable(
  'servers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** The lower-case name a command addresses it by; unique over every project, so a name never reads as two machines. */
    name: text('name').notNull(),
    role: text('role').notNull(),
    kind: text('kind', { enum: SERVER_KINDS }).notNull(),
    environment: text('environment', { enum: SERVER_ENVIRONMENTS }).notNull(),
    /** How a k8s machine's agent reaches its cluster (in_cluster or direct_key); null for any other kind. */
    k8sMode: text('k8s_mode', { enum: SERVER_K8S_MODES }),
    holderId: uuid('holder_id').references(() => users.id, { onDelete: 'set null' }),
    /** The users who alone decide this machine's approvals (REQ-126 BC-6); empty means no one approves on it (SERVER_NO_APPROVER). */
    approverIds: uuid('approver_ids').array().notNull().default(sql`'{}'::uuid[]`),
    /** The one project this machine holds declares full rights for its agent (REQ-132 BC-6); never set on a machine of several projects. */
    standingFullRights: boolean('standing_full_rights').notNull().default(false),
    agentSeenAt: timestamp('agent_seen_at', { withTimezone: true }),
    holderSeenAt: timestamp('holder_seen_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    nameUq: uniqueIndex('servers_name_uq').on(t.name),
    projectIdx: index('servers_project_idx').on(t.projectId, t.name),
    kindChk: check('servers_kind_chk', sql`${t.kind} IN (${inList(SERVER_KINDS)})`),
    k8sModeChk: check(
      'servers_k8s_mode_chk',
      sql`(${t.kind} = 'k8s' AND ${t.k8sMode} IN (${inList(SERVER_K8S_MODES)})) OR (${t.kind} <> 'k8s' AND ${t.k8sMode} IS NULL)`,
    ),
    environmentChk: check(
      'servers_environment_chk',
      sql`${t.environment} IN (${inList(SERVER_ENVIRONMENTS)})`,
    ),
  }),
);

/**
 * A service of a machine (REQ-126 BC-29): what runs inside it, owned by exactly one project. A
 * command is ordered for a service and runs only if the service's project is the commander's. The
 * machine's own `project_id` is the project responsible for it. A row holds no secret.
 */
export const serverServices = pgTable(
  'server_services',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    environment: text('environment', { enum: SERVER_ENVIRONMENTS }),
    addedByCommandId: uuid('added_by_command_id').references((): AnyPgColumn => serverCommands.id, {
      onDelete: 'set null',
    }),
    agentSeenAt: timestamp('agent_seen_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    nameUq: uniqueIndex('server_services_name_uq').on(t.serverId, t.name),
    projectIdx: index('server_services_project_idx').on(t.projectId, t.serverId),
    environmentChk: check(
      'server_services_environment_chk',
      sql`${t.environment} IN (${inList(SERVER_ENVIRONMENTS)})`,
    ),
  }),
);

const ALL_ACTIONS = [
  ...SERVER_READ_ACTIONS,
  ...SERVER_WRITE_ACTIONS,
  ...SERVER_APPROVAL_ACTIONS,
  ...SERVER_ACCESS_ACTIONS,
] as const;

/**
 * The history ledger (ISS-1847, REQ-126 BC-7, BC-15): one row per command, from the order to its
 * result: who ordered it, on which machine, what it was, the state before and after, and how it
 * came to run (at once, approved, or under an Auto grant). The row keeps the machine's name beside
 * its id, so the history stays readable after a machine is removed. It holds no secret: `params`,
 * `before` and `after` are names and values to change, and an order naming a credential is refused.
 */
export const serverCommands = pgTable(
  'server_commands',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    serverId: uuid('server_id').references(() => servers.id, { onDelete: 'set null' }),
    serverName: text('server_name').notNull(),
    /** The service the command was ordered for (BC-29); null on a row that predates services. */
    serviceName: text('service_name'),
    environment: text('environment', { enum: SERVER_ENVIRONMENTS }).notNull(),
    serviceEnvironment: text('service_environment', { enum: SERVER_ENVIRONMENTS }),
    action: text('action', { enum: ALL_ACTIONS }).notNull(),
    params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
    state: text('state', { enum: SERVER_COMMAND_STATES }).notNull(),
    mode: text('mode', { enum: SERVER_COMMAND_MODES }).notNull(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    actorAgency: text('actor_agency', { enum: ['human', 'agent'] }),
    actorTokenId: uuid('actor_token_id'),
    approverId: uuid('approver_id').references(() => users.id, { onDelete: 'set null' }),
    decisionNote: text('decision_note'),
    grantId: uuid('grant_id').references(() => serverAutoGrants.id, { onDelete: 'set null' }),
    before: jsonb('before').$type<Record<string, unknown>>(),
    after: jsonb('after').$type<Record<string, unknown>>(),
    result: text('result'),
    exitCode: integer('exit_code'),
    readName: text('read_name'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    /** When the infra agent took it to run; a claim with no report within the lease is closed failed. */
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    approversToldAt: timestamp('approvers_told_at', { withTimezone: true }),
    approversRemindedAt: timestamp('approvers_reminded_at', { withTimezone: true }),
  },
  (t) => ({
    waitingIdx: index('server_commands_waiting_idx')
      .on(t.createdAt)
      .where(sql`state = 'waiting_approval'`),
    openIdx: index('server_commands_open_idx')
      .on(t.state)
      .where(sql`state IN ('approved', 'running')`),
    serviceEnvironmentChk: check(
      'server_commands_service_environment_chk',
      sql`${t.serviceEnvironment} IN (${inList(SERVER_ENVIRONMENTS)})`,
    ),
    projectIdx: index('server_commands_project_idx').on(t.projectId, t.createdAt),
    serverIdx: index('server_commands_server_idx').on(t.projectId, t.serverName, t.createdAt),
    stateChk: check(
      'server_commands_state_chk',
      sql`${t.state} IN (${inList(SERVER_COMMAND_STATES)})`,
    ),
    modeChk: check('server_commands_mode_chk', sql`${t.mode} IN (${inList(SERVER_COMMAND_MODES)})`),
  }),
);

/**
 * An Auto grant (REQ-126 BC-23, BC-24): a cell (project x environment x action) that, for one
 * grantee until `expires_at`, runs without a per-command approval on the one service named, or on every
 * machine of the cell. Without an active row a cell waits. A revoke is read by the next command and claim, so
 * it takes effect at once; an expiry is read as the clock passes it, so nothing sweeps.
 */
export const serverAutoGrants = pgTable(
  'server_auto_grants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environment: text('environment', { enum: SERVER_ENVIRONMENTS }).notNull(),
    action: text('action', { enum: SERVER_WRITE_ACTIONS }).notNull(),
    serverName: text('server_name'),
    serviceName: text('service_name'),
    granteeId: uuid('grantee_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectIdx: index('server_auto_grants_project_idx').on(t.projectId, t.createdAt),
    cellIdx: index('server_auto_grants_cell_idx').on(
      t.projectId,
      t.environment,
      t.action,
      t.granteeId,
    ),
    actionChk: check(
      'server_auto_grants_action_chk',
      sql`${t.action} IN (${inList(SERVER_WRITE_ACTIONS)})`,
    ),
    scopeChk: check(
      'server_auto_grants_scope_chk',
      sql`(${t.serverName} IS NULL) = (${t.serviceName} IS NULL)`,
    ),
    environmentChk: check(
      'server_auto_grants_environment_chk',
      sql`${t.environment} IN (${inList(SERVER_ENVIRONMENTS)})`,
    ),
  }),
);

/**
 * A scoped access grant (REQ-126 BC-27, BC-28): a credential for one database or named apps of a
 * machine, asked by one grantee, approved by a holder of servers.approve, minted by the infra agent on
 * its host and handed to the grantee there. The row holds the kind, the scope, an opaque `handle`
 * and the host path the grantee reads it from; never the credential, a connection string or a token.
 * A revoke sets `revoked_at` at once; an expiry is read as the clock passes it; the agent drops the
 * credential on the host and stamps `dropped_at`.
 */
export const serverAccessGrants = pgTable(
  'server_access_grants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    serverId: uuid('server_id').references(() => servers.id, { onDelete: 'set null' }),
    serverName: text('server_name').notNull(),
    environment: text('environment', { enum: SERVER_ENVIRONMENTS }).notNull(),
    kind: text('kind', { enum: SERVER_ACCESS_KINDS }).notNull(),
    scope: jsonb('scope').$type<Record<string, unknown>>().notNull(),
    state: text('state', { enum: SERVER_ACCESS_STATES }).notNull(),
    granteeId: uuid('grantee_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    granteeAgency: text('grantee_agency', { enum: ['human', 'agent'] }),
    /** The credential the grantee asked on, for the production act its grant records (ISS-2418 c2). */
    granteeTokenId: uuid('grantee_token_id'),
    approverId: uuid('approver_id').references(() => users.id, { onDelete: 'set null' }),
    decisionNote: text('decision_note'),
    handle: text('handle'),
    handoffPath: text('handoff_path'),
    /** An `ssh_cert`'s signed certificate: public material, held whole. */
    certificate: text('certificate'),
    result: text('result'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** When the infra agent took it to mint; a claim with no report within the lease is closed failed. */
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by').references(() => users.id, { onDelete: 'set null' }),
    droppedAt: timestamp('dropped_at', { withTimezone: true }),
    /**
     * A standing `ssh_cert`: the grant stands until this day and its hour certificate is renewed
     * meanwhile; the renewals of one grant share `standing_id` (the first row's own id), so a
     * revoke of any one ends the chain.
     */
    standingUntil: timestamp('standing_until', { withTimezone: true }),
    standingId: uuid('standing_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    standingIdx: index('server_access_grants_standing_idx').on(t.standingId, t.createdAt),
    projectIdx: index('server_access_grants_project_idx').on(t.projectId, t.createdAt),
    stateChk: check(
      'server_access_grants_state_chk',
      sql`${t.state} IN (${inList(SERVER_ACCESS_STATES)})`,
    ),
    kindChk: check(
      'server_access_grants_kind_chk',
      sql`${t.kind} IN (${inList(SERVER_ACCESS_KINDS)})`,
    ),
  }),
);

/**
 * A recorded shell session (REQ-126 BC-15): one row per session a person or agent held on a
 * machine under an `ssh_cert` or `root_session` grant. Its entries are scrubbed of secrets before
 * they are stored, so the row and its entries hold no credential. A revoke of the grant cuts the
 * session at once (`state` cut, `end_reason` says why).
 */
export const serverSessions = pgTable(
  'server_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    serverId: uuid('server_id').references(() => servers.id, { onDelete: 'set null' }),
    serverName: text('server_name').notNull(),
    environment: text('environment', { enum: SERVER_ENVIRONMENTS }).notNull(),
    grantId: uuid('grant_id')
      .notNull()
      .references(() => serverAccessGrants.id, { onDelete: 'cascade' }),
    level: text('level', { enum: ['shell', 'root'] }).notNull(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    /** Who opened it: the machine's agent account, which may differ from the grantee. */
    openedBy: uuid('opened_by').references(() => users.id, { onDelete: 'set null' }),
    state: text('state', { enum: SERVER_SESSION_STATES }).notNull().default('open'),
    entryCount: integer('entry_count').notNull().default(0),
    endReason: text('end_reason'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => ({
    projectIdx: index('server_sessions_project_idx').on(t.projectId, t.startedAt),
    grantIdx: index('server_sessions_grant_idx').on(t.grantId, t.state),
    stateChk: check(
      'server_sessions_state_chk',
      sql`${t.state} IN (${inList(SERVER_SESSION_STATES)})`,
    ),
  }),
);

export const serverSessionEntries = pgTable(
  'server_session_entries',
  {
    sessionId: uuid('session_id')
      .notNull()
      .references(() => serverSessions.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    kind: text('kind', { enum: SERVER_SESSION_ENTRY_KINDS }).notNull(),
    /** Scrubbed before it was stored (packages/observability's scrubLogText). */
    text: text('text').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.sessionId, t.seq] }),
  }),
);

/**
 * A line the machine's agent runs for an open session (ISS-1847): a kubectl argv or a docker exec.
 * `line` is the raw order, held only until the line ends: a finished, failed or cancelled line keeps
 * `text` (scrubbed, as the history shows it) and no raw order, so no argument outlives its run.
 */
export const serverSessionLines = pgTable(
  'server_session_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => serverSessions.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    serverName: text('server_name').notNull(),
    environment: text('environment', { enum: SERVER_ENVIRONMENTS }).notNull(),
    kind: text('kind', { enum: SERVER_SESSION_LINE_KINDS }).notNull(),
    line: jsonb('line').$type<Record<string, unknown> | null>(),
    text: text('text').notNull(),
    mode: text('mode', { enum: ['approved', 'immediate'] }).notNull(),
    state: text('state', { enum: SERVER_SESSION_LINE_STATES }).notNull().default('pending'),
    orderedBy: uuid('ordered_by').references(() => users.id, { onDelete: 'set null' }),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    stateIdx: index('server_session_lines_state_idx').on(t.projectId, t.state, t.createdAt),
    sessionIdx: index('server_session_lines_session_idx').on(t.sessionId, t.state),
    stateChk: check(
      'server_session_lines_state_chk',
      sql`${t.state} IN (${inList(SERVER_SESSION_LINE_STATES)})`,
    ),
  }),
);

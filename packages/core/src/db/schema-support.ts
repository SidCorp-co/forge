import { FEEDBACK_PHASES } from '@forge/contracts/feedback';
import {
  SUPPORT_ACTION_KINDS,
  SUPPORT_ACTOR_KINDS,
  SUPPORT_FIX_STATES,
  SUPPORT_OWNER_CONSENT_ROUTES,
  SUPPORT_PROMISE_STATES,
  SUPPORT_PROPOSAL_KINDS,
  SUPPORT_REPORT_THREAD_BY,
} from '@forge/contracts/support';
import {
  CHANNEL_MEMBER_STATES,
  CHANNEL_NOTE_KINDS,
  CHANNEL_ROLES,
} from '@forge/contracts/support-channel';
import { OPERATIONS_SCOPES, SUPPORT_ROOM_KINDS } from '@forge/contracts/support-operations';
import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { agentSessions } from './schema-agent-sessions.js';
import { users } from './schema-auth.js';
import { conversations } from './schema-conversations.js';
import { feedback } from './schema-feedback.js';
import { issues } from './schema-issues.js';
import { integrationBindings } from './schema-project-config.js';
import { projects } from './schema-projects.js';

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const supportRooms = pgTable(
  'support_rooms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    bindingId: uuid('binding_id')
      .notNull()
      .references(() => integrationBindings.id, { onDelete: 'cascade' }),
    connectionId: uuid('connection_id').notNull(),
    rid: text('rid').notNull(),
    kind: text('kind', { enum: SUPPORT_ROOM_KINDS }).notNull().default('support'),
    scope: text('scope', { enum: OPERATIONS_SCOPES }),
    principalUserId: uuid('principal_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    sessionId: uuid('session_id').references(() => agentSessions.id, { onDelete: 'set null' }),
    reportThread: text('report_thread'),
    reportThreadBy: text('report_thread_by', { enum: SUPPORT_REPORT_THREAD_BY }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    bindingRidUq: uniqueIndex('support_rooms_binding_rid_uq').on(t.bindingId, t.rid),
    // a room is held per binding, never per connection: two bindings naming one rid on one bot are each placed
    principalUq: uniqueIndex('support_rooms_principal_uq').on(t.principalUserId),
    projectIdx: index('support_rooms_project_idx').on(t.projectId),
    kindChk: check('support_rooms_kind_chk', sql`${t.kind} IN (${inList(SUPPORT_ROOM_KINDS)})`),
    reportThreadChk: check(
      'support_rooms_report_thread_chk',
      sql`(${t.reportThread} IS NULL) = (${t.reportThreadBy} IS NULL) AND (${t.reportThreadBy} IS NULL OR ${t.reportThreadBy} IN (${inList(SUPPORT_REPORT_THREAD_BY)}))`,
    ),
    scopeChk: check(
      'support_rooms_scope_chk',
      sql`(${t.kind} = 'operations') = (${t.scope} IS NOT NULL) AND (${t.scope} IS NULL OR ${t.scope} IN (${inList(OPERATIONS_SCOPES)}))`,
    ),
  }),
);

// insert-only but for delivered_at; inputs and outputs are stored scrubbed
export const supportActions = pgTable(
  'support_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    roomId: uuid('room_id')
      .notNull()
      .references(() => supportRooms.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    thread: text('thread').notNull(),
    kind: text('kind', { enum: SUPPORT_ACTION_KINDS }).notNull(),
    actorKind: text('actor_kind', { enum: SUPPORT_ACTOR_KINDS }).notNull(),
    actorKey: text('actor_key'),
    actorLabel: text('actor_label'),
    tool: text('tool'),
    input: jsonb('input'),
    output: jsonb('output'),
    externalId: text('external_id'),
    proposalId: uuid('proposal_id'),
    feedbackId: uuid('feedback_id').references(() => feedback.id, { onDelete: 'set null' }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    sessionId: uuid('session_id').references(() => agentSessions.id, { onDelete: 'set null' }),
    turnId: uuid('turn_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    roomCreatedIdx: index('support_actions_room_created_idx').on(t.roomId, t.createdAt),
    projectCreatedIdx: index('support_actions_project_created_idx').on(t.projectId, t.createdAt),
    // a thread's lines, a room's bot accounts and a master post by its message id (ISS-2304 r22, 0919)
    roomThreadCreatedIdx: index('support_actions_room_thread_created_idx').on(
      t.roomId,
      t.thread,
      t.createdAt,
    ),
    botKeyIdx: index('support_actions_bot_key_idx')
      .on(t.roomId, t.actorKey)
      .where(sql`kind = 'message_in' AND (input->>'bot') = 'true'`),
    postExternalIdx: index('support_actions_post_external_idx')
      .on(t.roomId, t.externalId)
      .where(sql`tool = 'master_post'`),
    // the owed read's rows by the tool that wrote them, and its member lines by age (ISS-2304, 0877)
    toolCreatedIdx: index('support_actions_tool_created_idx')
      .on(t.tool, t.createdAt)
      .where(sql`tool IS NOT NULL`),
    messageInActorIdx: index('support_actions_message_in_actor_idx')
      .on(t.actorKind, t.createdAt)
      .where(sql`kind = 'message_in'`),
    sessionTurnIdx: index('support_actions_session_turn_idx')
      .on(t.sessionId, t.turnId)
      .where(sql`session_id IS NOT NULL`),
    undeliveredIdx: index('support_actions_undelivered_idx')
      .on(t.roomId, t.createdAt)
      .where(sql`kind = 'message_in' AND delivered_at IS NULL`),
    receiverIdx: index('support_actions_receiver_idx')
      .on(t.conversationId, t.createdAt)
      .where(sql`kind = 'message_in' AND output->'receiver'->>'state' IN ('pending', 'receiving')`),
    inboundUq: uniqueIndex('support_actions_inbound_uq')
      .on(t.roomId, t.externalId)
      .where(sql`kind = 'message_in'`),
    checkResultUq: uniqueIndex('support_actions_check_result_uq')
      .on(t.roomId, t.thread)
      .where(sql`kind = 'check_result'`),
    kindChk: check('support_actions_kind_chk', sql`${t.kind} IN (${inList(SUPPORT_ACTION_KINDS)})`),
    actorChk: check(
      'support_actions_actor_chk',
      sql`${t.actorKind} IN (${inList(SUPPORT_ACTOR_KINDS)}) AND (${t.actorKind} = 'member') = (${t.actorKey} IS NOT NULL)`,
    ),
    deliveredChk: check(
      'support_actions_delivered_chk',
      sql`${t.deliveredAt} IS NULL OR ${t.kind} = 'message_in'`,
    ),
  }),
);

export const supportProposals = pgTable(
  'support_proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    roomId: uuid('room_id')
      .notNull()
      .references(() => supportRooms.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    thread: text('thread').notNull(),
    kind: text('kind', { enum: SUPPORT_PROPOSAL_KINDS }).notNull().default('fix'),
    tool: text('tool'),
    args: jsonb('args').notNull().default({}),
    askerKey: text('asker_key').notNull(),
    askerLabel: text('asker_label'),
    code: text('code').notNull(),
    state: text('state', { enum: SUPPORT_FIX_STATES }).notNull().default('pending'),
    result: jsonb('result'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    declaredByProjectId: uuid('declared_by_project_id').references(() => projects.id, {
      onDelete: 'cascade',
    }),
    askMessage: text('ask_message'),
  },
  (t) => ({
    pendingCodeUq: uniqueIndex('support_proposals_pending_code_uq')
      .on(t.roomId, t.code)
      .where(sql`state = 'pending'`),
    stateChk: check(
      'support_proposals_state_chk',
      sql`${t.state} IN (${inList(SUPPORT_FIX_STATES)})`,
    ),
    codeChk: check('support_proposals_code_chk', sql`${t.code} ~ '^[A-HJ-NP-Z2-9]{6}$'`),
    decidedChk: check(
      'support_proposals_decided_chk',
      sql`(${t.state} = 'pending') = (${t.decidedAt} IS NULL)`,
    ),
    expiryChk: check('support_proposals_expiry_chk', sql`${t.expiresAt} > ${t.createdAt}`),
    kindChk: check(
      'support_proposals_kind_chk',
      sql`${t.kind} IN (${inList(SUPPORT_PROPOSAL_KINDS)}) AND (${t.kind} = 'fix') = (${t.tool} IS NOT NULL)`,
    ),
    masterFixChk: check(
      'support_proposals_master_fix_chk',
      sql`(${t.declaredByProjectId} IS NULL AND ${t.askMessage} IS NULL) OR (${t.kind} = 'fix' AND ${t.declaredByProjectId} IS NOT NULL AND ${t.askMessage} IS NOT NULL)`,
    ),
  }),
);

export const supportFeedbackLinks = pgTable(
  'support_feedback_links',
  {
    feedbackId: uuid('feedback_id')
      .primaryKey()
      .references(() => feedback.id, { onDelete: 'cascade' }),
    roomId: uuid('room_id')
      .notNull()
      .references(() => supportRooms.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    thread: text('thread').notNull(),
    lastPhase: text('last_phase', { enum: FEEDBACK_PHASES }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (t) => ({
    openIdx: index('support_feedback_links_open_idx').on(t.projectId).where(sql`closed_at IS NULL`),
    phaseChk: check(
      'support_feedback_links_phase_chk',
      sql`${t.lastPhase} IN (${inList(FEEDBACK_PHASES)})`,
    ),
  }),
);

export const supportPromises = pgTable(
  'support_promises',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    roomId: uuid('room_id')
      .notNull()
      .references(() => supportRooms.id, { onDelete: 'cascade' }),
    thread: text('thread').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    environment: text('environment').notNull(),
    askerKey: text('asker_key').notNull(),
    askerLabel: text('asker_label'),
    state: text('state', { enum: SUPPORT_PROMISE_STATES }).notNull().default('open'),
    servedCommit: text('served_commit'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
  },
  (t) => ({
    // one open promise per thread, issue and environment: asked again, the same promise stands
    openUq: uniqueIndex('support_promises_open_uq')
      .on(t.roomId, t.thread, t.issueId, t.environment)
      .where(sql`state = 'open'`),
    openProjectIdx: index('support_promises_open_project_idx')
      .on(t.projectId)
      .where(sql`state = 'open'`),
    issueIdx: index('support_promises_issue_idx').on(t.issueId),
    stateChk: check(
      'support_promises_state_chk',
      sql`${t.state} IN (${inList(SUPPORT_PROMISE_STATES)})`,
    ),
    answeredChk: check(
      'support_promises_answered_chk',
      sql`(${t.state} = 'open') = (${t.answeredAt} IS NULL) AND (${t.servedCommit} IS NULL OR ${t.state} = 'reached')`,
    ),
  }),
);

// a consent given again after a withdrawal is a new row, so the history is read whole
export const supportOwnerConsents = pgTable(
  'support_owner_consents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    roomId: uuid('room_id')
      .notNull()
      .references(() => supportRooms.id, { onDelete: 'cascade' }),
    bindingId: uuid('binding_id')
      .notNull()
      .references(() => integrationBindings.id, { onDelete: 'cascade' }),
    ownerKey: text('owner_key').notNull(),
    ownerLabel: text('owner_label'),
    thread: text('thread').notNull(),
    route: text('route', { enum: SUPPORT_OWNER_CONSENT_ROUTES }).notNull().default('message'),
    givenMessage: text('given_message'),
    givenAt: timestamp('given_at', { withTimezone: true }).notNull().defaultNow(),
    withdrawnMessage: text('withdrawn_message'),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  },
  (t) => ({
    standingUq: uniqueIndex('support_owner_consents_standing_uq')
      .on(t.roomId, t.bindingId)
      .where(sql`withdrawn_at IS NULL`),
    projectIdx: index('support_owner_consents_project_idx').on(t.projectId),
    withdrawnChk: check(
      'support_owner_consents_withdrawn_chk',
      sql`(${t.withdrawnAt} IS NULL) = (${t.withdrawnMessage} IS NULL)`,
    ),
    routeChk: check(
      'support_owner_consents_route_chk',
      sql`${t.route} IN (${inList(SUPPORT_OWNER_CONSENT_ROUTES)}) AND (${t.route} = 'message') = (${t.givenMessage} IS NOT NULL)`,
    ),
  }),
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

// holds no token: the credential it yields is kept as the owner-acts project secret
export const supportOwnerSignIns = pgTable(
  'support_owner_sign_ins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    roomId: uuid('room_id')
      .notNull()
      .references(() => supportRooms.id, { onDelete: 'cascade' }),
    bindingId: uuid('binding_id')
      .notNull()
      .references(() => integrationBindings.id, { onDelete: 'cascade' }),
    thread: text('thread').notNull(),
    ownerKey: text('owner_key').notNull(),
    stateHash: text('state_hash').notNull(),
    verifierEnc: bytea('verifier_enc').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    outcome: text('outcome'),
  },
  (t) => ({
    stateUq: uniqueIndex('support_owner_sign_ins_state_uq').on(t.stateHash),
    projectIdx: index('support_owner_sign_ins_project_idx').on(t.projectId),
    completedChk: check(
      'support_owner_sign_ins_completed_chk',
      sql`(${t.completedAt} IS NULL) = (${t.outcome} IS NULL)`,
    ),
  }),
);

export const supportChannels = pgTable(
  'support_channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    rid: text('rid').notNull(),
    agentRole: text('agent_role'),
    agentBox: text('agent_box'),
    agentAddress: text('agent_address'),
    agentDeclaredAt: timestamp('agent_declared_at', { withTimezone: true }),
    agentDeclaredBy: uuid('agent_declared_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectRidUq: uniqueIndex('support_channels_project_rid_uq').on(t.projectId, t.rid),
  }),
);

export const supportChannelMembers = pgTable(
  'support_channel_members',
  {
    channelId: uuid('channel_id')
      .notNull()
      .references(() => supportChannels.id, { onDelete: 'cascade' }),
    username: text('username').notNull(),
    roles: text('roles').array().notNull(),
    askFor: text('ask_for'),
    address: text('address'),
    state: text('state', { enum: CHANNEL_MEMBER_STATES }).notNull(),
    confirmedBy: uuid('confirmed_by').references(() => users.id, { onDelete: 'set null' }),
    sourceMessage: text('source_message'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ name: 'support_channel_members_pk', columns: [t.channelId, t.username] }),
    rolesChk: check(
      'support_channel_members_roles_chk',
      sql`cardinality(${t.roles}) >= 1 AND ${t.roles} <@ ARRAY[${inList(CHANNEL_ROLES)}]::text[]`,
    ),
    stateChk: check(
      'support_channel_members_state_chk',
      sql`${t.state} IN (${inList(CHANNEL_MEMBER_STATES)})`,
    ),
  }),
);

export const supportChannelRules = pgTable(
  'support_channel_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => supportChannels.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: CHANNEL_NOTE_KINDS }).notNull().default('rule'),
    text: text('text').notNull(),
    recheck: text('recheck'),
    author: text('author'),
    messageId: text('message_id'),
    thread: text('thread'),
    addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (t) => ({
    messageUq: uniqueIndex('support_channel_rules_message_uq')
      .on(t.channelId, t.messageId)
      .where(sql`removed_at IS NULL AND message_id IS NOT NULL AND kind = 'rule'`),
    kindChk: check(
      'support_channel_rules_kind_chk',
      sql`${t.kind} IN ('rule', 'decision', 'wait') AND (${t.kind} = 'rule' OR (${t.recheck} IS NOT NULL AND ${t.messageId} IS NOT NULL))`,
    ),
    sourceChk: check(
      'support_channel_rules_source_chk',
      sql`(${t.messageId} IS NULL) = (${t.author} IS NULL) AND (${t.messageId} IS NULL) = (${t.thread} IS NULL)`,
    ),
  }),
);

export const supportChannelCommonIssues = pgTable(
  'support_channel_common_issues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => supportChannels.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    questionKey: text('question_key').notNull(),
    answer: text('answer').notNull(),
    threads: text('threads').array().notNull(),
    feedbackId: uuid('feedback_id').references(() => feedback.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (t) => ({
    questionUq: uniqueIndex('support_channel_common_issues_question_uq')
      .on(t.channelId, t.questionKey)
      .where(sql`removed_at IS NULL`),
    threadsChk: check(
      'support_channel_common_issues_threads_chk',
      sql`cardinality(${t.threads}) >= 2 OR cardinality(${t.threads}) = 0`,
    ),
  }),
);

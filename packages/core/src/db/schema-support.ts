// A support group's and an operations room's record (REQ-75), owned by the `support` domain: the
// room and the one session that answers it, every action taken in it, the fixes and filings waiting
// on their asker, and the Feedback the session recorded with the thread it is followed in.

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

/**
 * One room a session answers: a support group (`kind` support, one per binding) or an operations
 * room (`kind` operations, several per binding, each with its `scope`). The `rocketchat` binding that
 * names it, the room, the agent account its session acts as (a member of nothing, like a widget's),
 * and the session that answers it. An operations room's project is the binding's: its home, whose
 * box serves the session.
 */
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
    /**
     * The room's report thread (ISS-1224, migration 0653): where a master's post naming no thread and
     * core's room-down line land, never the top level. Named by a person (`person`), or opened once
     * by Forge (`forge`) with one anchor line at the top level.
     */
    reportThread: text('report_thread'),
    reportThreadBy: text('report_thread_by', { enum: SUPPORT_REPORT_THREAD_BY }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    bindingRidUq: uniqueIndex('support_rooms_binding_rid_uq').on(t.bindingId, t.rid),
    // a room is held per binding, never per connection: two bindings naming one rid on one bot are
    // each placed, and a switched-off binding's room holds nothing back (ISS-933, migration 0600)
    // every room has an account of its own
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

/**
 * Every action in a support group, insert-only but for `delivered_at`, which a `message_in` row
 * takes when a turn hands it to the session. Inputs and outputs are stored scrubbed.
 */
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
    /** The Rocket.Chat account id for a member's act; null for the session's and core's. */
    actorKey: text('actor_key'),
    actorLabel: text('actor_label'),
    tool: text('tool'),
    input: jsonb('input'),
    output: jsonb('output'),
    /** The Rocket.Chat message this action is: the inbound message, or the line posted. */
    externalId: text('external_id'),
    proposalId: uuid('proposal_id'),
    feedbackId: uuid('feedback_id').references(() => feedback.id, { onDelete: 'set null' }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    /** The room's session that took this act, where a turn of it did (ISS-1029). */
    sessionId: uuid('session_id').references(() => agentSessions.id, { onDelete: 'set null' }),
    /** The turn it was taken in: the credential core handed that one turn (ISS-1029). */
    turnId: uuid('turn_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    roomCreatedIdx: index('support_actions_room_created_idx').on(t.roomId, t.createdAt),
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
    // one result per firing of a scheduled check (REQ-77 BC-13), whichever turn sends it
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

/**
 * A change the session proposed, waiting on the one account that asked, or what became of it: a
 * `fix` through the product API (its `tool`), or a Feedback `filing` (no tool, `support/propose.ts`).
 */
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

/**
 * A Feedback item the session recorded, and the thread its result is told in once it is final
 * (REQ-75 r6 BC-15). `last_phase` is the phase it was last read at; nothing is posted for one.
 */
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
    /** The phase the item was last read at. */
    lastPhase: text('last_phase', { enum: FEEDBACK_PHASES }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** Set when its result was told (it shipped, was confirmed or was declined): nothing more is. */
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

/**
 * A promise a room's session made a person in their thread (ISS-1012): to tell them when an issue of
 * a project the room follows reaches an environment, named as that project's document names it. The
 * support-results watch answers it once (`support/promise-watch.ts`): `reached` when the environment
 * first serves a commit holding the issue's landing, `dropped` when the issue is, `untracked` when
 * Forge can no longer read what the environment serves. Nothing is answered twice.
 */
export const supportPromises = pgTable(
  'support_promises',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    roomId: uuid('room_id')
      .notNull()
      .references(() => supportRooms.id, { onDelete: 'cascade' }),
    thread: text('thread').notNull(),
    /** The issue's project: the room's home, or a project its channel agent follows. */
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    /** The environment by the project document's own name for it. */
    environment: text('environment').notNull(),
    /** Who asked: the member's chat account id, and their name as the group shows it. */
    askerKey: text('asker_key').notNull(),
    askerLabel: text('asker_label'),
    state: text('state', { enum: SUPPORT_PROMISE_STATES }).notNull().default('open'),
    /** The commit the environment served when the promise was answered `reached`. */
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

/**
 * The owner's consent to a room acting as him in a product (ISS-1013, REQ-85 BC-3): who gave it (the
 * chat account the binding names as owner, as the server signed his message), when, which product
 * (the support-api binding), which room, and the message he said it in. Withdrawn by his word, it
 * keeps the message and the time, and the room acts as him no more. One standing consent per room
 * and product; a consent given again after a withdrawal is a new row, so the history is read whole.
 */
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
    /** The product: the project's support-api binding the room acts in. */
    bindingId: uuid('binding_id')
      .notNull()
      .references(() => integrationBindings.id, { onDelete: 'cascade' }),
    /** The owner's chat account id, as the server signed his message, and his name as the group shows it. */
    ownerKey: text('owner_key').notNull(),
    ownerLabel: text('owner_label'),
    thread: text('thread').notNull(),
    /**
     * How he gave it (ISS-1047): `message`, in his own words in his room, or `sign_in`, by confirming
     * the sign-in core started for him in the product.
     */
    route: text('route', { enum: SUPPORT_OWNER_CONSENT_ROUTES }).notNull().default('message'),
    /** The owner's own message saying he agrees; null where he gave it by signing in. */
    givenMessage: text('given_message'),
    givenAt: timestamp('given_at', { withTimezone: true }).notNull().defaultNow(),
    /** The owner's own message taking it back, and when; both null while it stands. */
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

/**
 * A sign-in core started for the owner in a product (ISS-1047, REQ-85 BC-3): the room and thread
 * it was asked in, the owner the binding named then, the hash of the OAuth `state` the product
 * returns the browser with, and the PKCE verifier, sealed. Spent once: `completedAt` with what came
 * of it. It holds no token; the credential it yields is kept as the owner-acts project secret.
 */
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
    /** `kept`, or why nothing was: the product's refusal, his decline, or the binding changed. */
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

/**
 * A bound group's channel record (REQ-75 r6 BC-41): one per project and group, read by every room
 * row of that project bound to the group, whichever bot answers it.
 */
export const supportChannels = pgTable(
  'support_channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    rid: text('rid').notNull(),
    // the agent outside Forge answering the group, as it last declared itself (REQ-75 r7 BC-42)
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

/**
 * A member of a channel by Rocket.Chat username (BC-31..BC-34): the roles the bot inferred or a
 * person confirmed, and what to ask them for. No email or other personal data (BC-40).
 */
export const supportChannelMembers = pgTable(
  'support_channel_members',
  {
    channelId: uuid('channel_id')
      .notNull()
      .references(() => supportChannels.id, { onDelete: 'cascade' }),
    username: text('username').notNull(),
    roles: text('roles').array().notNull(),
    askFor: text('ask_for'),
    /** How the person is addressed here (`anh Thanh`), as they or a person confirmed it (ISS-1741). */
    address: text('address'),
    state: text('state', { enum: CHANNEL_MEMBER_STATES }).notNull(),
    confirmedBy: uuid('confirmed_by').references(() => users.id, { onDelete: 'set null' }),
    /** The message the bot read its inference from. */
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

/**
 * A channel rule (BC-35): an instruction a team member gave, linked to the message it came from, or a
 * rule a person added in Forge (no message). A removed rule keeps its row.
 */
export const supportChannelRules = pgTable(
  'support_channel_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => supportChannels.id, { onDelete: 'cascade' }),
    /** `rule` (a standing instruction), or the room's notebook: a `decision` or an open `wait` (ISS-1834). */
    kind: text('kind', { enum: CHANNEL_NOTE_KINDS }).notNull().default('rule'),
    text: text('text').notNull(),
    /** When a decision or a wait is to be read again; null for a rule. */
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

/**
 * A question asked in several threads, with its one answer (BC-36); a defect links its Feedback. The
 * session's names two threads or more; one a person adds on the channel's page names none (ISS-1184).
 */
export const supportChannelCommonIssues = pgTable(
  'support_channel_common_issues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => supportChannels.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    /** The question folded to lower case and single spaces: one common issue per question. */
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

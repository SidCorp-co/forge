import { conversationAdapters } from './schema-vocabulary.js';

import { relations, sql } from 'drizzle-orm';
import {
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
import type { PresenceConfig } from './schema-agent-selves.js';
import { users } from './schema-auth.js';
import { ecosystems } from './schema-ecosystem.js';
import { projects } from './schema-projects.js';
import { requirements } from './schema-requirements.js';

export const conversationShapes = ['direct', 'group'] as const;
export type ConversationShape = (typeof conversationShapes)[number];

export const conversationModes = ['assistant', 'agent'] as const;
export type ConversationMode = (typeof conversationModes)[number];

export const conversationMessageRoles = ['user', 'assistant', 'system'] as const;
export type ConversationMessageRole = (typeof conversationMessageRoles)[number];

export const conversationParticipantKinds = ['person', 'handle'] as const;
export type ConversationParticipantKind = (typeof conversationParticipantKinds)[number];

export interface ConversationOrigin {
  chatSessionId: string;
  projectId: string;
  userId: string | null;
  userKey: string | null;
  title: string | null;
  source: string;
  messages: unknown;
  createdAt: string;
  updatedAt: string;
  mintedHandleUserId: string | null;
}

export interface RoomQuiet {
  since: string;
  by: string | null;
}

export type RoomPresence = Pick<
  PresenceConfig,
  'dormantMs' | 'backoffAfter' | 'loopBounceMs' | 'loopLimit' | 'answerInGroup'
> & { quiet?: RoomQuiet | undefined };

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    adapter: text('adapter', { enum: conversationAdapters }).notNull(),
    externalId: text('external_id').notNull(),
    shape: text('shape', { enum: conversationShapes }).notNull().default('direct'),
    mode: text('mode', { enum: conversationModes }),
    title: text('title'),
    origin: jsonb('origin').$type<ConversationOrigin | null>(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    presence: jsonb('presence').$type<RoomPresence | null>(),
    ecosystemId: uuid('ecosystem_id').references(() => ecosystems.id, { onDelete: 'restrict' }),
    // set when the room opens, never changed: it selects the BA door's narrow tool set
    requirementId: uuid('requirement_id').references(() => requirements.id, {
      onDelete: 'cascade',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    venueUnique: uniqueIndex('conversations_venue_unique').on(t.adapter, t.externalId),
    updatedIdx: index('conversations_updated_idx').on(t.updatedAt),
    archivedIdx: index('conversations_archived_idx').on(t.archivedAt),
    adapterKnown: check(
      'conversations_adapter_known',
      sql`${t.adapter} IN ('web','widget','rocketchat','telegram')`,
    ),
    shapeKnown: check('conversations_shape_known', sql`${t.shape} IN ('direct','group')`),
    modeKnown: check(
      'conversations_mode_known',
      sql`${t.mode} IS NULL OR ${t.mode} IN ('assistant','agent')`,
    ),
  }),
);

export const conversationPins = pgTable(
  'conversation_pins',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    pinnedAt: timestamp('pinned_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.conversationId] }),
  }),
);

// written before the line is posted, so a thread is told once across restarts
export const conversationLastResorts = pgTable(
  'conversation_last_resorts',
  {
    adapter: text('adapter').notNull(),
    venue: text('venue').notNull(),
    kind: text('kind', { enum: ['offline', 'turn_failed', 'rate_limited'] }).notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.adapter, t.venue] }),
    kindChk: check(
      'conversation_last_resorts_kind_chk',
      sql`${t.kind} IN ('offline', 'turn_failed', 'rate_limited')`,
    ),
  }),
);

export const conversationParticipants = pgTable(
  'conversation_participants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: conversationParticipantKinds }).notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    externalKey: text('external_key'),
    label: text('label'),
    addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (t) => ({
    liveUserUnique: uniqueIndex('conversation_participants_live_user_unique')
      .on(t.conversationId, t.userId)
      .where(sql`removed_at IS NULL AND user_id IS NOT NULL`),
    conversationIdx: index('conversation_participants_conversation_idx').on(t.conversationId),
    userIdx: index('conversation_participants_user_idx').on(t.userId),
    projectIdx: index('conversation_participants_project_idx').on(t.projectId),
    kindKnown: check('conversation_participants_kind_known', sql`${t.kind} IN ('person','handle')`),
    handleHasProject: check(
      'conversation_participants_handle_has_project',
      sql`${t.kind} <> 'handle' OR ${t.removedAt} IS NOT NULL OR ${t.projectId} IS NOT NULL`,
    ),
    handleHasUser: check(
      'conversation_participants_handle_has_user',
      sql`${t.kind} <> 'handle' OR ${t.userId} IS NOT NULL`,
    ),
    personIdentified: check(
      'conversation_participants_person_identified',
      sql`${t.kind} <> 'person' OR ${t.userId} IS NOT NULL OR ${t.externalKey} IS NOT NULL`,
    ),
  }),
);

export const conversationMessages = pgTable(
  'conversation_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    role: text('role', { enum: conversationMessageRoles }).notNull(),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    authorLabel: text('author_label'),
    // no FK on purpose: a gone token must refuse the turn, where `set null` would widen it to the person's whole role
    authorTokenId: uuid('author_token_id'),
    content: text('content').notNull(),
    externalId: text('external_id'),
    authorKey: text('author_key'),
    images: jsonb('images'),
    blocks: jsonb('blocks'),
    deliveryProof: jsonb('delivery_proof'),
    silenceReason: text('silence_reason'),
    replyToExternalId: text('reply_to_external_id'),
    awaitsReply: boolean('awaits_reply').notNull().default(false),
    // null waits on nobody; never infer it from who wrote last
    awaitsReplyFrom: uuid('awaits_reply_from').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    seqUnique: uniqueIndex('conversation_messages_seq_unique').on(t.conversationId, t.seq),
    awaitsReplyAgent: check(
      'conversation_messages_awaits_reply_agent',
      sql`NOT ${t.awaitsReply} OR (${t.role} = 'assistant' AND ${t.silenceReason} IS NULL)`,
    ),
    awaitsReplyFromAwaits: check(
      'conversation_messages_awaits_reply_from_awaits',
      sql`${t.awaitsReplyFrom} IS NULL OR ${t.awaitsReply}`,
    ),
    externalIdx: index('conversation_messages_external_idx')
      .on(t.externalId)
      .where(sql`external_id IS NOT NULL`),
    roleKnown: check(
      'conversation_messages_role_known',
      sql`${t.role} IN ('user','assistant','system')`,
    ),
  }),
);

export const conversationWindowOrigins = ['inbound', 'heartbeat', 'onboarding_handoff'] as const;
export type ConversationWindowOrigin = (typeof conversationWindowOrigins)[number];

export const conversationWindowCutReasons = ['quiet', 'deadline', 'overflow'] as const;
export type ConversationWindowCutReason = (typeof conversationWindowCutReasons)[number];

export const conversationWindowDecisions = [
  'answered',
  'nothing-to-say',
  'guard-backoff',
  'guard-agent-loop',
  'guard-dormant',
  'authority-refused',
  'unreachable',
  'undetermined',
  'handed-off',
  'stopped',
] as const;
export type ConversationWindowDecision = (typeof conversationWindowDecisions)[number];

export const conversationWindows = pgTable(
  'conversation_windows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    adapter: text('adapter', { enum: conversationAdapters }).notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    extendedAt: timestamp('extended_at', { withTimezone: true }).notNull().defaultNow(),
    firstSeq: integer('first_seq').notNull(),
    lastSeq: integer('last_seq').notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    deliveryReservedAt: timestamp('delivery_reserved_at', { withTimezone: true }),
    claimedBy: text('claimed_by'),
    cutReason: text('cut_reason', { enum: conversationWindowCutReasons }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    decision: text('decision', { enum: conversationWindowDecisions }),
    decisionDetail: jsonb('decision_detail'),
    origin: text('origin', { enum: conversationWindowOrigins }).notNull().default('inbound'),
  },
  (t) => ({
    originKnown: check(
      'conversation_windows_origin_known',
      sql`${t.origin} IN ('inbound','heartbeat','onboarding_handoff')`,
    ),
    oneCollecting: uniqueIndex('conversation_windows_one_collecting')
      .on(t.conversationId)
      .where(sql`claimed_at IS NULL AND closed_at IS NULL`),
    dueIdx: index('conversation_windows_due_idx')
      .on(t.adapter, t.extendedAt)
      .where(sql`closed_at IS NULL`),
    holdIdx: index('conversation_windows_hold_idx')
      .on(t.adapter, t.openedAt)
      .where(sql`claimed_at IS NULL`),
    conversationIdx: index('conversation_windows_conversation_idx').on(
      t.conversationId,
      t.closedAt,
    ),
    adapterKnown: check(
      'conversation_windows_adapter_known',
      sql`${t.adapter} IN ('web','widget','rocketchat','telegram')`,
    ),
    cutReasonKnown: check(
      'conversation_windows_cut_reason_known',
      sql`${t.cutReason} IS NULL OR ${t.cutReason} IN ('quiet','deadline','overflow')`,
    ),
    decisionKnown: check(
      'conversation_windows_decision_known',
      sql`${t.decision} IS NULL OR ${t.decision} IN ('answered','nothing-to-say','guard-backoff','guard-agent-loop','guard-dormant','authority-refused','unreachable','undetermined','handed-off','stopped')`,
    ),
    closedHasDecision: check(
      'conversation_windows_closed_has_decision',
      sql`(${t.closedAt} IS NULL) = (${t.decision} IS NULL)`,
    ),
    closedWasClaimed: check(
      'conversation_windows_closed_was_claimed',
      sql`${t.closedAt} IS NULL OR ${t.claimedAt} IS NOT NULL`,
    ),
    seqOrder: check('conversation_windows_seq_order', sql`${t.lastSeq} >= ${t.firstSeq}`),
  }),
);

export const conversationAttachments = pgTable(
  'conversation_attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    uploaderId: uuid('uploader_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    path: text('path').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    conversationIdx: index('conversation_attachments_conversation_idx').on(t.conversationId),
    uploaderIdx: index('conversation_attachments_uploader_idx').on(t.uploaderId),
  }),
);

export const conversationsRelations = relations(conversations, ({ many }) => ({
  participants: many(conversationParticipants),
  messages: many(conversationMessages),
  windows: many(conversationWindows),
  attachments: many(conversationAttachments),
}));

export const conversationAttachmentsRelations = relations(conversationAttachments, ({ one }) => ({
  conversation: one(conversations, {
    fields: [conversationAttachments.conversationId],
    references: [conversations.id],
  }),
  uploader: one(users, { fields: [conversationAttachments.uploaderId], references: [users.id] }),
}));

export const conversationWindowsRelations = relations(conversationWindows, ({ one }) => ({
  conversation: one(conversations, {
    fields: [conversationWindows.conversationId],
    references: [conversations.id],
  }),
}));

export const conversationParticipantsRelations = relations(conversationParticipants, ({ one }) => ({
  conversation: one(conversations, {
    fields: [conversationParticipants.conversationId],
    references: [conversations.id],
  }),
  user: one(users, { fields: [conversationParticipants.userId], references: [users.id] }),
}));

export const conversationMessagesRelations = relations(conversationMessages, ({ one }) => ({
  conversation: one(conversations, {
    fields: [conversationMessages.conversationId],
    references: [conversations.id],
  }),
  author: one(users, { fields: [conversationMessages.authorUserId], references: [users.id] }),
}));

export { type ConversationAdapter, conversationAdapters } from './schema-vocabulary.js';

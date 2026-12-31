// The channel receiver's argument tree and its three ledgers (ISS-2039, REQ-143), owned by the
// `conversations` module beside the transcript they refer to. A node is the agent's own wording of
// what a message means with that message's transcript id and no message text; a placement is one act

import {
  TREE_ASK_STATES,
  TREE_DECISION_BASES,
  TREE_DECISION_STATES,
  TREE_NODE_KINDS,
  TREE_NODE_STATES,
  TREE_PLACE_ACTS,
  TREE_VISIBILITIES,
  type TreeFields,
} from '@forge/contracts/conversation-tree';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  check,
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
import { conversationMessages, conversations } from './schema-conversations.js';
import { projects } from './schema-projects.js';

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/** A point of a channel's tree. `visibility` is derived from the room's shape when the point is born. */
export const conversationNodes = pgTable(
  'conversation_nodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: TREE_NODE_KINDS }).notNull(),
    state: text('state', { enum: TREE_NODE_STATES }).notNull().default('open'),
    /** The agent's own wording of what the message means; never the message's text. */
    statement: text('statement').notNull(),
    /** Exact identifiers, amounts and names, kept as given. */
    fields: jsonb('fields').$type<TreeFields>().notNull().default({}),
    parentId: uuid('parent_id').references((): AnyPgColumn => conversationNodes.id, {
      onDelete: 'set null',
    }),
    visibility: text('visibility', { enum: TREE_VISIBILITIES }).notNull(),
    bornMessageId: uuid('born_message_id')
      .notNull()
      .references(() => conversationMessages.id, { onDelete: 'cascade' }),
    lastTouchedAt: timestamp('last_touched_at', { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    /** Archive v1's marker: a closed point carrying it leaves the default read after one idle interval. */
    archiveMarkedAt: timestamp('archive_marked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    conversationStateIdx: index('conversation_nodes_conversation_state_idx').on(
      t.conversationId,
      t.state,
    ),
    projectIdx: index('conversation_nodes_project_idx')
      .on(t.projectId, t.visibility)
      .where(sql`project_id IS NOT NULL`),
    parentIdx: index('conversation_nodes_parent_idx').on(t.parentId),
    kindChk: check('conversation_nodes_kind_chk', sql`${t.kind} IN (${inList(TREE_NODE_KINDS)})`),
    stateChk: check(
      'conversation_nodes_state_chk',
      sql`${t.state} IN (${inList(TREE_NODE_STATES)})`,
    ),
    visibilityChk: check(
      'conversation_nodes_visibility_chk',
      sql`${t.visibility} IN (${inList(TREE_VISIBILITIES)})`,
    ),
    notOwnParentChk: check(
      'conversation_nodes_not_own_parent_chk',
      sql`${t.parentId} IS NULL OR ${t.parentId} <> ${t.id}`,
    ),
  }),
);

/**
 * One act of one message at one revision: `(conversation, message, revision, ord)` is unique, so a
 * message placed twice at the same revision yields the same nodes. `fingerprint` is the hash of the
 * whole request, so a repeat with another body is refused by name instead of silently ignored.
 */
export const conversationPlacements = pgTable(
  'conversation_placements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id')
      .notNull()
      .references(() => conversationMessages.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull().default(1),
    ord: integer('ord').notNull(),
    act: text('act', { enum: TREE_PLACE_ACTS }).notNull(),
    nodeId: uuid('node_id')
      .notNull()
      .references(() => conversationNodes.id, { onDelete: 'cascade' }),
    fingerprint: text('fingerprint').notNull(),
    placedBy: uuid('placed_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    keyUq: uniqueIndex('conversation_placements_key_uq').on(
      t.conversationId,
      t.messageId,
      t.revision,
      t.ord,
    ),
    nodeIdx: index('conversation_placements_node_idx').on(t.nodeId),
    messageIdx: index('conversation_placements_message_idx').on(t.messageId),
    actChk: check('conversation_placements_act_chk', sql`${t.act} IN (${inList(TREE_PLACE_ACTS)})`),
    revisionChk: check('conversation_placements_revision_chk', sql`${t.revision} >= 1`),
  }),
);

/**
 * A question asked of a person. The row is written, and the slot held, before the question is
 * sent; a second outstanding ask of the same person on the same subject in the same project cannot
 * exist (the partial unique index), whichever channel it would be sent in.
 */
export const conversationAsks = pgTable(
  'conversation_asks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** `user:<uuid>` for a person Forge knows, `ext:<adapter>:<key>` for one it does not. */
    personKey: text('person_key').notNull(),
    personLabel: text('person_label'),
    subject: text('subject').notNull(),
    subjectKey: text('subject_key').notNull(),
    statement: text('statement').notNull(),
    nodeId: uuid('node_id').references(() => conversationNodes.id, { onDelete: 'set null' }),
    state: text('state', { enum: TREE_ASK_STATES }).notNull().default('reserved'),
    visibility: text('visibility', { enum: TREE_VISIBILITIES }).notNull(),
    reservedAt: timestamp('reserved_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentMessageId: uuid('sent_message_id').references(() => conversationMessages.id, {
      onDelete: 'set null',
    }),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    settledMessageId: uuid('settled_message_id').references(() => conversationMessages.id, {
      onDelete: 'set null',
    }),
    reservedBy: uuid('reserved_by').references(() => users.id, { onDelete: 'set null' }),
    questionId: uuid('question_id'),
  },
  (t) => ({
    outstandingUq: uniqueIndex('conversation_asks_outstanding_uq')
      .on(t.personKey, t.projectId, t.subjectKey)
      .where(sql`state IN ('reserved', 'sent')`),
    questionOutstandingUq: uniqueIndex('conversation_asks_question_outstanding_uq')
      .on(t.questionId)
      .where(sql`question_id IS NOT NULL AND state IN ('reserved', 'sent')`),
    conversationIdx: index('conversation_asks_conversation_idx').on(t.conversationId, t.state),
    stateChk: check('conversation_asks_state_chk', sql`${t.state} IN (${inList(TREE_ASK_STATES)})`),
    visibilityChk: check(
      'conversation_asks_visibility_chk',
      sql`${t.visibility} IN (${inList(TREE_VISIBILITIES)})`,
    ),
    settledChk: check(
      'conversation_asks_settled_chk',
      sql`(${t.state} IN ('reserved', 'sent')) = (${t.settledAt} IS NULL)`,
    ),
  }),
);

/**
 * A decision of a person, with the messages it stands on. At most one is `effective` for a
 * (project, scope, subject); a later one by the right person marks it `superseded`. Closing or
 * archiving a point never touches a decision.
 */
export const conversationDecisions = pgTable(
  'conversation_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull().default('project'),
    scopeKey: text('scope_key').notNull(),
    subject: text('subject').notNull(),
    subjectKey: text('subject_key').notNull(),
    statement: text('statement').notNull(),
    conditions: text('conditions'),
    /** The kind of choice it settles, as worded, and the folded key a precedent lookup matches. */
    kind: text('kind'),
    kindKey: text('kind_key'),
    decidedByKey: text('decided_by_key').notNull(),
    decidedByLabel: text('decided_by_label'),
    decidedByUserId: uuid('decided_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    evidence: uuid('evidence').array().notNull(),
    sourceMessageId: uuid('source_message_id'),
    saidAt: timestamp('said_at', { withTimezone: true }),
    nodeId: uuid('node_id').references(() => conversationNodes.id, { onDelete: 'set null' }),
    state: text('state', { enum: TREE_DECISION_STATES }).notNull().default('effective'),
    basis: text('basis', { enum: TREE_DECISION_BASES }).notNull().default('stated'),
    visibility: text('visibility', { enum: TREE_VISIBILITIES }).notNull(),
    supersededBy: uuid('superseded_by').references((): AnyPgColumn => conversationDecisions.id, {
      onDelete: 'set null',
    }),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    effectiveUq: uniqueIndex('conversation_decisions_effective_uq')
      .on(t.projectId, t.scopeKey, t.subjectKey)
      .where(sql`state = 'effective'`),
    conversationIdx: index('conversation_decisions_conversation_idx').on(t.conversationId),
    kindIdx: index('conversation_decisions_kind_idx')
      .on(t.projectId, t.kindKey)
      .where(sql`state = 'effective' AND kind_key IS NOT NULL`),
    nodeIdx: index('conversation_decisions_node_idx').on(t.nodeId).where(sql`node_id IS NOT NULL`),
    stateChk: check(
      'conversation_decisions_state_chk',
      sql`${t.state} IN (${inList(TREE_DECISION_STATES)})`,
    ),
    basisChk: check(
      'conversation_decisions_basis_chk',
      sql`${t.basis} IN (${inList(TREE_DECISION_BASES)})`,
    ),
    visibilityChk: check(
      'conversation_decisions_visibility_chk',
      sql`${t.visibility} IN (${inList(TREE_VISIBILITIES)})`,
    ),
    saidChk: check(
      'conversation_decisions_said_chk',
      sql`${t.saidAt} IS NOT NULL AND ${t.sourceMessageId} IS NOT NULL`,
    ),
    evidenceChk: check('conversation_decisions_evidence_chk', sql`cardinality(${t.evidence}) >= 1`),
    supersededChk: check(
      'conversation_decisions_superseded_chk',
      sql`(${t.state} = 'superseded') = (${t.supersededAt} IS NOT NULL)`,
    ),
  }),
);

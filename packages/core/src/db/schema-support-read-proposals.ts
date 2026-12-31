import type { SupportRead } from '@forge/contracts/support';
import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { projects, users } from './schema.js';
import { integrationBindings } from './schema-project-config.js';

/** A production read proposed for a binding's grant (ISS-2095 c64): nothing runs it until approved. */
export const supportReadProposals = pgTable(
  'support_read_proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    bindingId: uuid('binding_id')
      .notNull()
      .references(() => integrationBindings.id, { onDelete: 'cascade' }),
    read: jsonb('read').$type<SupportRead>().notNull(),
    reason: text('reason').notNull(),
    status: text('status', { enum: ['proposed', 'approved', 'rejected'] })
      .notNull()
      .default('proposed'),
    proposedBy: uuid('proposed_by').references(() => users.id, { onDelete: 'set null' }),
    decidedBy: uuid('decided_by').references(() => users.id, { onDelete: 'set null' }),
    decisionReason: text('decision_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => ({
    projectIdx: index('support_read_proposals_project_idx').on(t.projectId, t.createdAt),
  }),
);

// ISS-1785 (REQ-128 BC-1/BC-2), owned by the `support` domain beside its rooms (`schema-support.ts`):
// the ledger of the work a room agent ordered of its project's hands. A `master_ask` carries a fact and
// is answered once; an order carries work that outlives a session, so it is a row of its own: filed
// against the member's message that asked for it, held under a lease by whichever pane or pipeline run
// claimed it, and settled only by a result handed back to its thread. A lease that lapses frees the
// order for the next claimant, so a replaced session never drops it.

import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { issues } from './schema-issues.js';
import { projects } from './schema-projects.js';
import { supportRooms } from './schema-support.js';

export const WORK_ORDER_STATUSES = ['filed', 'claimed', 'done', 'failed', 'declined'] as const;
export type WorkOrderStatus = (typeof WORK_ORDER_STATUSES)[number];

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const supportWorkOrders = pgTable(
  'support_work_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    roomId: uuid('room_id')
      .notNull()
      .references(() => supportRooms.id, { onDelete: 'cascade' }),
    /** The project whose hands are ordered: the one whose pane or pipeline claims it. */
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    thread: text('thread').notNull(),
    /** The member's chat message that asked for the work: the order's identity and where a replacement resumes from. */
    messageId: text('message_id').notNull(),
    /** What the member wrote, kept so a replacement reads the request without the member resubmitting it. */
    messageText: text('message_text').notNull(),
    askerKey: text('asker_key'),
    askerLabel: text('asker_label'),
    /** The outcome the room agent asked for, in its words. */
    work: text('work').notNull(),
    issueId: uuid('issue_id').references(() => issues.id, { onDelete: 'set null' }),
    status: text('status', { enum: WORK_ORDER_STATUSES }).notNull().default('filed'),
    /** The account that holds the claim, and until when: a lapsed lease is claimable again. */
    claimedBy: uuid('claimed_by').references(() => users.id, { onDelete: 'set null' }),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    /** How many times it was claimed: above one, a replacement took it up. */
    attempts: integer('attempts').notNull().default(0),
    /** The last progress note of its holder, so a replacement resumes from it. */
    checkpoint: text('checkpoint'),
    result: text('result'),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // one order per member message and project: a session that files it again finds the first
    messageUq: uniqueIndex('support_work_orders_message_uq').on(t.roomId, t.messageId, t.projectId),
    openIdx: index('support_work_orders_open_idx')
      .on(t.projectId, t.createdAt)
      .where(sql`status IN ('filed', 'claimed')`),
    statusChk: check(
      'support_work_orders_status_chk',
      sql`${t.status} IN (${inList(WORK_ORDER_STATUSES)})`,
    ),
  }),
);

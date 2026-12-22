import type { InferSelectModel } from 'drizzle-orm';
import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { devices } from './schema-devices.js';
import { projects } from './schema-projects.js';

/** One hold per runner box (REQ-137 BC-8): who holds the machine, until when and why. */
export const machineHolds = pgTable('machine_holds', {
  deviceId: uuid('device_id')
    .primaryKey()
    .references(() => devices.id, { onDelete: 'cascade' }),
  holderProjectId: uuid('holder_project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  reason: text('reason').notNull(),
  until: timestamp('until', { withTimezone: true }).notNull(),
  placedAt: timestamp('placed_at', { withTimezone: true }).notNull().defaultNow(),
});

export type MachineHoldRow = InferSelectModel<typeof machineHolds>;

import { jsonb, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core';
import { devices } from './schema-devices.js';

/** What each project may run on a runner box, as `devices/run-slots-work.ts` last worked it out. */
export const boxSlots = pgTable('box_slots', {
  deviceId: uuid('device_id')
    .primaryKey()
    .references(() => devices.id, { onDelete: 'cascade' }),
  answer: jsonb('answer').notNull(),
  workedOutAt: timestamp('worked_out_at', { withTimezone: true }).notNull(),
});

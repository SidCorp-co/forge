// ISS-1243 (owner, 2026-11-15), owned by the `support` domain beside its rooms (`schema-support.ts`),
// kept apart only for size: a chat sender's temporary account. A room agent's ask of a master is a case (`schema-cases.ts`).

import { sql } from 'drizzle-orm';
import { check, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { conversationAdapters } from './schema-vocabulary.js';

/**
 * The temporary account of a chat sender who holds no Forge account (item 10): one per chat identity,
 * made on its first message, so who wrote and what they wrote before resolve for everyone. It is no
 * `users` row: it holds no email, password, token, OAuth account, membership or grant, so it can never
 * sign in and nothing can act as it. Linked later (`linkedUserId`), its history stays keyed on the same
 * chat identity and reads as that user's.
 */
export const chatTemporaryAccounts = pgTable(
  'chat_temporary_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    source: text('source', { enum: conversationAdapters }).notNull(),
    externalNamespace: text('external_namespace').notNull(),
    externalId: text('external_id').notNull(),
    externalLabel: text('external_label'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** The Forge account it was linked to, once a link or a naming confirmed one. */
    linkedUserId: uuid('linked_user_id').references(() => users.id, { onDelete: 'set null' }),
    linkedAt: timestamp('linked_at', { withTimezone: true }),
  },
  (t) => ({
    identityUq: uniqueIndex('chat_temporary_accounts_identity_uq').on(
      t.source,
      t.externalNamespace,
      t.externalId,
    ),
    linkedChk: check(
      'chat_temporary_accounts_linked_chk',
      sql`${t.linkedUserId} IS NULL OR ${t.linkedAt} IS NOT NULL`,
    ),
  }),
);

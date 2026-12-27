import { TOKEN_EXPOSURE_ACTS, TOKEN_EXPOSURE_RESULTS } from '@forge/contracts/token-exposure';
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { organizations } from './schema-orgs.js';

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/** Each administrative lookup and revoke of a token by prefix (REQ-131 BC-6); holds no token value. */
export const tokenExposureEvents = pgTable(
  'token_exposure_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    act: text('act', { enum: TOKEN_EXPOSURE_ACTS }).notNull(),
    result: text('result', { enum: TOKEN_EXPOSURE_RESULTS }).notNull(),
    prefix: text('prefix').notNull(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    /** Kept as ids with no key: the record outlives the token and the account. */
    tokenId: uuid('token_id'),
    accountId: uuid('account_id'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index('token_exposure_events_org_idx').on(t.orgId, t.at),
    actChk: check(
      'token_exposure_events_act_chk',
      sql`${t.act} IN (${inList(TOKEN_EXPOSURE_ACTS)})`,
    ),
    resultChk: check(
      'token_exposure_events_result_chk',
      sql`${t.result} IN (${inList(TOKEN_EXPOSURE_RESULTS)})`,
    ),
  }),
);

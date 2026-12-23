import { sql } from 'drizzle-orm';
import { check, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { organizations } from './schema-orgs.js';

/** The agent kinds an organization holds one account for. */
export const ORG_AGENT_KINDS = ['babo', 'room-agent'] as const;
export type OrgAgentKind = (typeof ORG_AGENT_KINDS)[number];

/**
 * The one agent account of each kind an organization's agents write as (REQ-137 BC-4, BC-6): Babo's
 * chat turns write under it, naming the agent, with the person the turn answers kept as the token's
 * `on_behalf_of`. Minted lazily on the kind's first turn in the organization (`credentials/org-agent-account.ts`);
 * the account is a member of each project it acts in, granted per project.
 */
export const orgAgentAccounts = pgTable(
  'org_agent_accounts',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ORG_AGENT_KINDS }).notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    orgKindUq: uniqueIndex('org_agent_accounts_org_kind_uq').on(t.orgId, t.kind),
    userUq: uniqueIndex('org_agent_accounts_user_uq').on(t.userId),
    kindChk: check('org_agent_accounts_kind_chk', sql`${t.kind} IN ('babo', 'room-agent')`),
  }),
);

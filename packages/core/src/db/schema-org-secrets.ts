import { ORG_SECRET_EVENT_ACTS } from '@forge/contracts/org-secrets';
import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { organizations } from './schema-orgs.js';
import { projects } from './schema-projects.js';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const orgSecrets = pgTable(
  'org_secrets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    name: text('name').notNull(),
    valueEnc: bytea('value_enc').notNull(),
    fingerprint: text('fingerprint').notNull(),
    version: integer('version').notNull().default(1),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    refUq: uniqueIndex('org_secrets_ref_uq').on(t.orgId, t.scope, t.name),
    scopeChk: check('org_secrets_scope_chk', sql`${t.scope} ~ '^[a-z][a-z0-9-]{0,62}$'`),
    nameChk: check('org_secrets_name_chk', sql`${t.name} ~ '^[a-z][a-z0-9-]{0,62}$'`),
  }),
);

export const orgSecretDeclarations = pgTable(
  'org_secret_declarations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    orgSecretId: uuid('org_secret_id')
      .notNull()
      .references(() => orgSecrets.id, { onDelete: 'cascade' }),
    declaredBy: uuid('declared_by').references(() => users.id, { onDelete: 'set null' }),
    declaredAt: timestamp('declared_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectSecretUq: uniqueIndex('org_secret_declarations_uq').on(t.projectId, t.orgSecretId),
    secretIdx: index('org_secret_declarations_secret_idx').on(t.orgSecretId),
  }),
);

export const orgSecretEvents = pgTable(
  'org_secret_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    ref: text('ref').notNull(),
    act: text('act', { enum: ORG_SECRET_EVENT_ACTS }).notNull(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    actorTokenId: uuid('actor_token_id'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index('org_secret_events_org_idx').on(t.orgId, t.at),
    actChk: check('org_secret_events_act_chk', sql`${t.act} IN (${inList(ORG_SECRET_EVENT_ACTS)})`),
  }),
);

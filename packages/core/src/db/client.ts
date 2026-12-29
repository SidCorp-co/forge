import { AsyncLocalStorage } from 'node:async_hooks';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import {
  CONNECTION_NAMES,
  connectionBudget,
  NO_PARALLEL_WORKERS,
} from '../lib/connection-budget.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { timeQueries, watchStatements } from './query-timing.js';
import * as baseSchema from './schema.js';
import * as activitySchema from './schema-activity.js';
import * as agentSelvesSchema from './schema-agent-selves.js';
import * as agentSessionEventsSchema from './schema-agent-session-events.js';
import * as backfillMarkersSchema from './schema-backfill-markers.js';
import * as boxSlotsSchema from './schema-box-slots.js';
import * as chatDecisionsSchema from './schema-chat-decisions.js';
import * as chatProposalsSchema from './schema-chat-proposals.js';
import * as conversationsSchema from './schema-conversations.js';
import * as deployLocksSchema from './schema-deploy-locks.js';
import * as issueCriteriaSchema from './schema-issue-criteria.js';
import * as issueLeasesSchema from './schema-issue-leases.js';
import * as issueWorkStateSchema from './schema-issue-work-state.js';
import * as journalSchema from './schema-journal.js';
import * as machineHoldsSchema from './schema-machine-holds.js';
import * as masterCharterSchema from './schema-master-charter.js';
import * as masterFailuresSchema from './schema-master-failures.js';
import * as masterPassesSchema from './schema-master-passes.js';
import * as masterWorkSeenSchema from './schema-master-work-seen.js';
import * as memoryRevisionsSchema from './schema-memory-revisions.js';
import * as memoryUpkeepSchema from './schema-memory-upkeep.js';
import * as projectConfigSchema from './schema-project-config.js';
import * as questionsSchema from './schema-questions.js';
import * as rateLimitsSchema from './schema-rate-limits.js';
import * as repoProjectionSchema from './schema-repo-projection.js';
import * as rocketchatSchema from './schema-rocketchat.js';
import * as runLedgerSchema from './schema-run-ledger.js';
import * as sessionInboxSchema from './schema-session-inbox.js';
import * as speakerLinksSchema from './schema-speaker-links.js';
import * as transcriptIndexSchema from './schema-transcript-index.js';
import * as unauditedTransitionsSchema from './schema-unaudited-transitions.js';
import { refuseBareDates } from './sql-timestamp.js';
import { heardStatement } from './table-writes.js';

const schema = {
  ...baseSchema,
  ...activitySchema,
  ...agentSelvesSchema,
  ...conversationsSchema,
  ...chatProposalsSchema,
  ...chatDecisionsSchema,
  ...transcriptIndexSchema,
  ...journalSchema,
  ...masterCharterSchema,
  ...masterFailuresSchema,
  ...masterPassesSchema,
  ...masterWorkSeenSchema,
  ...projectConfigSchema,
  ...questionsSchema,
  ...rateLimitsSchema,
  ...rocketchatSchema,
  ...agentSessionEventsSchema,
  ...backfillMarkersSchema,
  ...sessionInboxSchema,
  ...memoryRevisionsSchema,
  ...memoryUpkeepSchema,
  ...deployLocksSchema,
  ...issueLeasesSchema,
  ...issueWorkStateSchema,
  ...issueCriteriaSchema,
  ...runLedgerSchema,
  ...machineHoldsSchema,
  ...boxSlotsSchema,
  ...speakerLinksSchema,
  ...unauditedTransitionsSchema,
  ...repoProjectionSchema,
};

let queryClient: ReturnType<typeof postgres> | undefined;

/** The query pool's options: its size is its share of the process's connection budget (ISS-1020). */
export function queryClientOptions() {
  return {
    max: connectionBudget(env.DATABASE_CONNECTIONS).queries,
    connection: {
      application_name: CONNECTION_NAMES.queries,
      ...NO_PARALLEL_WORKERS,
      statement_timeout: env.DATABASE_STATEMENT_TIMEOUT_MS,
      idle_in_transaction_session_timeout: env.DATABASE_IDLE_IN_TX_TIMEOUT_MS,
      // Postgres compiles a statement it costs above `jit_above_cost` before running it, and a read
      // whose correlated subqueries it costs per row crosses that at a few hundred rows. Measured on
      // dev, 2026-10-26: catalog-api's release list ran a 48 ms verdict read after 2.2 s of compiling,
      // three times over. Core's statements are short; none is the long analytic scan JIT pays for.
      jit: 'off',
    },
  } satisfies postgres.Options<Record<string, never>>;
}

function buildDb() {
  queryClient = postgres(env.DATABASE_URL, queryClientOptions());

  const built = drizzle(queryClient, { schema });
  refuseBareDates(queryClient);
  timeQueries(queryClient);
  watchStatements((text) => heardStatement(text, afterCommit));
  return built;
}

export type Db = ReturnType<typeof buildDb>;

let instance: Db | undefined;
const bound = new Map<string | symbol, unknown>();

function currentDb(): Db {
  instance ??= buildDb();
  return instance;
}

const commitHooks = new AsyncLocalStorage<Array<() => void>>();

/**
 * Runs `fn` after the `db.transaction` it is called inside commits, or at once outside any. A
 * transaction that rolls back runs none of its hooks.
 */
export function afterCommit(fn: () => void): void {
  const hooks = commitHooks.getStore();
  if (hooks) hooks.push(fn);
  else runHook(fn);
}

function runHook(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    logger.error({ err }, 'db: an after-commit hook threw');
  }
}

const transactionWithHooks = (async (...args: Parameters<Db['transaction']>) => {
  const hooks: Array<() => void> = [];
  const result = await commitHooks.run(hooks, () => currentDb().transaction(...args));
  for (const fn of hooks) runHook(fn);
  return result;
}) as Db['transaction'];

export const db: Db = new Proxy({} as Db, {
  get(_target, prop) {
    if (prop === 'transaction') return transactionWithHooks;
    const real = currentDb();
    const value = Reflect.get(real as object, prop, real);
    if (typeof value !== 'function') return value;
    if (Object.hasOwn(real as object, prop)) return value;
    let fn = bound.get(prop);
    if (fn === undefined) {
      fn = value.bind(real);
      bound.set(prop, fn);
    }
    return fn;
  },
  has: (_target, prop) => prop in (currentDb() as object),
});

/** A transaction, never the pool: for a write that must commit with its caller's. */
export type TxOnly = Parameters<Parameters<Db['transaction']>[0]>[0];

export type Tx = Db | TxOnly;

export async function closeDb(): Promise<void> {
  if (queryClient === undefined) return;
  await queryClient.end({ timeout: 5 });
  queryClient = undefined;
  instance = undefined;
  bound.clear();
}

import { type CommandResponse, type ConstructorOptions, PgBoss, type Queue } from 'pg-boss';
import {
  CONNECTION_NAMES,
  connectionBudget,
  NO_PARALLEL_WORKERS_OPTIONS,
} from '../lib/connection-budget.js';
import { env } from '../lib/env.js';
import { onBossError } from './boss-errors.js';
import { carryOverV10Jobs } from './v10-carry-over.js';

/**
 * pg-boss 12 cannot migrate the version-24 schema 10.4.2 wrote in `pgboss`, so it installs here
 * and `carryOverV10Jobs` copies what was still waiting. `pgboss` is left as 10.4.2 wrote it; ADR
 * 0008 names the condition for dropping it.
 */
export const BOSS_SCHEMA = 'pgboss_v12';

/** A `retentionSeconds` for a queue whose waiting jobs are a record nothing may expire. */
export const KEEP_WAITING_JOBS_SECONDS = 2_147_483_647;

/**
 * pg-boss's options: its pool is its share of the process's connection budget (ISS-1020), where its
 * default of 10 alone was most of what two containers in a deploy may hold.
 */
export function bossOptions(): ConstructorOptions {
  return {
    connectionString: env.DATABASE_URL,
    schema: BOSS_SCHEMA,
    max: connectionBudget(env.DATABASE_CONNECTIONS).queue,
    application_name: CONNECTION_NAMES.queue,
    options: NO_PARALLEL_WORKERS_OPTIONS,
  };
}

let instance: PgBoss | null = null;

function getBoss(): PgBoss {
  if (!instance) {
    instance = new PgBoss(bossOptions());
    // never without this: an `error` nobody listens for is thrown out of a loop nothing awaits
    instance.on('error', onBossError);
  }
  return instance;
}

/**
 * Transparent lazy proxy preserving the original `boss.<method>()` API. PgBoss
 * is only constructed on the first property access, never at import.
 */
export const boss: PgBoss = new Proxy({} as PgBoss, {
  get(_target, prop, receiver) {
    const b = getBoss();
    const value = Reflect.get(b as object, prop, receiver);
    return typeof value === 'function' ? value.bind(b) : value;
  },
  set(_target, prop, value) {
    return Reflect.set(getBoss() as object, prop, value);
  },
  has(_target, prop) {
    return prop in (getBoss() as object);
  },
});

/**
 * Creates the queue, or brings an existing one to `options`: pg-boss's `createQueue` ignores the
 * options of a queue that already exists. A policy cannot be changed in place, so a queue that
 * exists under another one is refused by name.
 */
export async function declareQueue(name: string, options: Omit<Queue, 'name'> = {}): Promise<void> {
  await boss.createQueue(name, options);
  const existing = await boss.getQueue(name);
  const policy = options.policy ?? 'standard';
  if (existing && existing.policy !== policy) {
    throw new Error(
      `queue \`${name}\` exists with policy \`${existing.policy}\`, and this build declares \`${policy}\`; a policy is not changed in place`,
    );
  }
  const { policy: _policy, partition: _partition, ...updatable } = options;
  if (Object.keys(updatable).length > 0) await boss.updateQueue(name, updatable);
}

/**
 * How many jobs a pg-boss command changed. pg-boss 12.36 returns `{ jobs, requested, affected }` and
 * declares `CommandResponse` empty, so the count is read here once, and its absence is refused.
 */
export function affectedBy(response: CommandResponse): number {
  const affected = (response as { affected?: unknown }).affected;
  if (typeof affected !== 'number') {
    throw new Error(
      'pg-boss returned no affected count; this build reads the 12.36 command response',
    );
  }
  return affected;
}

let started = false;

export async function startBoss(): Promise<void> {
  if (started) return;
  await boss.start();
  started = true;
  await carryOverV10Jobs(boss);
}

// pg-boss waits 30 s for active jobs by default, past core's whole shutdown budget
// (`src/shutdown.ts:SHUTDOWN_LIMITS`); this wait fits in what HTTP's drain leaves of it (ISS-930)
const STOP_JOBS_TIMEOUT_MS = 8_000;

export async function stopBoss(): Promise<void> {
  if (!started) return;
  await boss.stop({ graceful: true, timeout: STOP_JOBS_TIMEOUT_MS });
  started = false;
}

export function isBossStarted(): boolean {
  return started;
}

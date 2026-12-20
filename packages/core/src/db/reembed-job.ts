import type postgres from 'postgres';
import { logger } from '../lib/logger.js';
import {
  closeReembedWindow,
  openReembedWindow,
  reembedWindowOpen,
  reembedWindowStatus,
  updateReembedWindow,
} from '../lib/reembed-status.js';
import { RefusalError } from '../lib/refusal.js';
import {
  acceptedSkipsOf,
  type ReembedEmbedder,
  type ReembedTarget,
  reembedSession,
  reembedSlice,
  reembedTargetOf,
  storedEmbeddingDim,
  storedEmbeddingDims,
  tablesNotAt,
} from './reembed-vectors.js';

/**
 * The re-embed as a background job of the serving core (ISS-1988): the boot only decides whether
 * the window is open (`openReembedWindowAtBoot`), and a process timer runs one bounded slice per
 * tick (`reembedTick`). Nothing here fails the boot on the model.
 */

/**
 * The same failure this many ticks running ends the retrying: a swap that fails identically every
 * tick holds ACCESS EXCLUSIVE on the table each time and will never get better by itself. The
 * window then reads `stopped` with the error named, until the core restarts.
 */
export const REEMBED_STOP_AFTER = 5;
let lastFailure: { message: string; count: number } | null = null;

/** One core at a time stages and swaps: the session that holds this advisory lock is the job. */
const JOB_LOCK = 'forge.embeddings.reembed';

export interface ReembedJobDeps {
  databaseUrl: string | undefined;
  environment: Record<string, string | undefined>;
  /** The model call for a target; the caller supplies it, this module imports no integration. */
  embedder: (target: ReembedTarget) => ReembedEmbedder;
  maxBatches?: number;
}

/**
 * Called by the boot, after the migrations. With a re-embed configured and any stored vector
 * column not yet at the model's dimension the window opens and the job will run; the boot goes
 * on. Without one a column that disagrees with `EMBEDDINGS_DIM` is refused by name, as before.
 */
export async function openReembedWindowAtBoot(
  embeddingsDim: number,
  environment: Record<string, string | undefined>,
): Promise<void> {
  const target = reembedTargetOf(environment);
  if (!target) {
    const stored = await storedEmbeddingDim();
    if (stored !== embeddingsDim) {
      throw new Error(
        `EMBEDDINGS_DIM=${embeddingsDim} does not match the memories.embedding column dimension (${stored}). Changing the embedding dimension takes EMBEDDINGS_REEMBED_MODEL and EMBEDDINGS_REEMBED_DIM on the running core, which re-embeds every stored vector in the background.`,
      );
    }
    return;
  }
  if (target.dim !== embeddingsDim) {
    throw new RefusalError(
      [
        {
          code: 'EMBEDDINGS_REEMBED_CONFIG',
          path: '',
          detail: `EMBEDDINGS_REEMBED_DIM=${target.dim} is not EMBEDDINGS_DIM=${embeddingsDim}: the core embeds at EMBEDDINGS_DIM, so the re-embed must end at it`,
        },
      ],
      'EMBEDDINGS_REEMBED_CONFIG',
    );
  }
  // a half-finished run (memories already swapped) still has columns behind: ask every table
  const dims = await storedEmbeddingDims();
  if (Object.values(dims).some((d) => d !== target.dim)) openReembedWindow(target);
}

let session: postgres.Sql | null = null;
let sessionOpener: ((url: string) => postgres.Sql) | null = null;

/** Test-only: the session factory a test supplies, and its reset. */
export function setReembedSessionOpener(open: ((url: string) => postgres.Sql) | null): void {
  sessionOpener = open;
}

async function endSession(): Promise<void> {
  const s = session;
  session = null;
  await s?.end({ timeout: 5 });
}

/**
 * One tick of the job: a no-op where no window is open; otherwise the core that holds the lock
 * runs one slice, and every other core only notices when the columns have all been swapped. A
 * failure is named on the window (health), logged, and retried by the next tick; it never throws
 * into the timer and never touches serving.
 */
export async function reembedTick(deps: ReembedJobDeps): Promise<void> {
  if (!reembedWindowOpen()) return;
  if (reembedWindowStatus()?.state === 'stopped') return;
  try {
    if (!deps.databaseUrl) throw new Error('DATABASE_URL is not set');
    const target = reembedTargetOf(deps.environment);
    if (!target) throw new Error('the window is open but EMBEDDINGS_REEMBED_MODEL is not set');
    session ??= (sessionOpener ?? reembedSession)(deps.databaseUrl);
    const sql = session;
    const [lock] = await sql<{ locked: boolean }[]>`
      SELECT pg_try_advisory_lock(hashtext(${JOB_LOCK})) AS locked`;
    if (!lock?.locked) {
      if ((await tablesNotAt(sql, target.dim)).length === 0) await finish(target);
      return;
    }
    try {
      const result = await reembedSlice(sql, target, deps.embedder(target), {
        ...(deps.maxBatches !== undefined ? { maxBatches: deps.maxBatches } : {}),
        accepted: acceptedSkipsOf(deps.environment),
        log: (line) => logger.info(line),
      });
      lastFailure = null;
      if (result.done) {
        await finish(target);
        return;
      }
      const blocked = result.tables.some((t) => t.state === 'blocked_by_skips');
      updateReembedWindow({
        state: blocked ? 'blocked' : 'running',
        tables: result.tables,
        skips: result.skips,
        skipCount: result.skipCount,
      });
      if (blocked) {
        logger.warn(
          { skips: result.skipCount },
          'embeddings.reembed: every row is staged but the swap is blocked by rows the model refused; resolve or accept them (EMBEDDINGS_REEMBED_ACCEPT_SKIPS)',
        );
      }
    } finally {
      await sql`SELECT pg_advisory_unlock(hashtext(${JOB_LOCK}))`;
    }
  } catch (err) {
    const message = (err as Error).message;
    // the same failure by its words with the numbers taken out: a Postgres segment name and a byte count differ every time
    const same = message.replace(/\d+/g, '#');
    lastFailure =
      lastFailure?.message === same
        ? { message: same, count: lastFailure.count + 1 }
        : { message: same, count: 1 };
    if (lastFailure.count >= REEMBED_STOP_AFTER) {
      updateReembedWindow({
        state: 'stopped',
        error: `REEMBED_STOPPED: the same failure ${lastFailure.count} times running, so the job no longer retries it (restart the core after fixing it): ${message}`,
      });
      logger.error(
        { err: message, failures: lastFailure.count },
        'embeddings.reembed: REEMBED_STOPPED, the same failure every tick; no further retry',
      );
      await endSession();
      return;
    }
    updateReembedWindow({ state: 'failed', error: message });
    logger.error({ err: message }, 'embeddings.reembed: slice stopped, the next tick retries');
  }
}

async function finish(target: ReembedTarget): Promise<void> {
  closeReembedWindow();
  await endSession();
  logger.info(
    { model: target.model, dim: target.dim },
    'embeddings.reembed: finished, vectors are at the new dimension',
  );
}

/** Test-only. */
export async function resetReembedJob(): Promise<void> {
  lastFailure = null;
  await endSession();
  closeReembedWindow();
}

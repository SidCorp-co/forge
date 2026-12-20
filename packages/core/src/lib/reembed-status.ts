/**
 * Where the background re-embed stands (ISS-1988), kept so health, search and every write can name
 * it. The re-embed runs inside the serving core, not the boot migrate, so for as long as a stored
 * vector column is still at the old dimension the running model's vectors cannot be compared with
 * it or written into it.
 *
 * The mixed-dimension window, decided: while it is open the core's own embeddings calls refuse by
 * name (`EmbeddingUnavailableError` carrying `reembedWindowText()`), which is the path every
 * caller already takes for an unavailable provider. A search therefore runs its keyword leg only
 * and says why, a write stores its row with no vector and says why, the backfill sweeps wait, and
 * no query vector of the new dimension ever meets a column of the old one. The re-embed job uses
 * its own embedder, so it is not refused. The window closes when the job has swapped every column.
 */

export interface ReembedSkip {
  table: string;
  id: string;
  reason: string;
}

export interface ReembedTableStatus {
  table: string;
  state: 'already_at_target' | 'staging' | 'blocked_by_skips' | 'swapped';
  staged: number;
  total: number;
}

export interface ReembedWindowStatus {
  /** `running`: batches are being staged; `blocked`: every row is staged but skips stand unresolved; `failed`: the last slice stopped by name, the next tick retries; `stopped`: the same failure came `REEMBED_STOP_AFTER` times running, so the job no longer retries it until the core restarts and `error` says what to fix. */
  state: 'running' | 'blocked' | 'failed' | 'stopped';
  model: string;
  dim: number;
  tables: ReembedTableStatus[];
  /** Rows the model refused, newest first, capped; `skipCount` is the whole count. */
  skips: ReembedSkip[];
  skipCount: number;
  error?: string;
  updatedAt: string;
}

let standing: ReembedWindowStatus | null = null;

/** The window opens: stored vectors are at a dimension other than the one this core embeds at. */
export function openReembedWindow(target: { model: string; dim: number }): void {
  standing = {
    state: 'running',
    model: target.model,
    dim: target.dim,
    tables: [],
    skips: [],
    skipCount: 0,
    updatedAt: new Date().toISOString(),
  };
}

export function updateReembedWindow(patch: Partial<Omit<ReembedWindowStatus, 'updatedAt'>>): void {
  if (!standing) return;
  const next = { ...standing, ...patch, updatedAt: new Date().toISOString() };
  if (patch.state !== 'failed' && !('error' in patch)) delete next.error;
  standing = next;
}

export function closeReembedWindow(): void {
  standing = null;
}

export function reembedWindowOpen(): boolean {
  return standing !== null;
}

export function reembedWindowStatus(): ReembedWindowStatus | null {
  return standing;
}

/** The sentence an embeddings call, a search, a write and health say while the window is open. */
export function reembedWindowText(): string {
  if (!standing) return 'embeddings re-embed is not running';
  const done = standing.tables.reduce((n, t) => n + t.staged, 0);
  const all = standing.tables.reduce((n, t) => n + t.total, 0);
  const progress = all > 0 ? ` (${done} of ${all} rows staged)` : '';
  const skips =
    standing.skipCount > 0
      ? `; ${standing.skipCount} row(s) the model refused hold the swap until each is resolved or accepted`
      : '';
  return `embeddings re-embed to ${standing.model} (${standing.dim} dimensions) is in progress${progress}${skips}: stored vectors are still at the old dimension, so no vector is written or compared until it finishes`;
}

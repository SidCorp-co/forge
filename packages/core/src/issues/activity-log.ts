import { namedRunIdOfCall } from '../credentials/pat-scope.js';
import { db, type Tx } from '../db/client.js';
import { activityLog } from '../db/schema.js';

/**
 * A row's payload with the run that made the write (ISS-2415 c1): the one given, else the run the
 * call names by `x-forge-run`. A payload already naming its `run` (a merge mark's) keeps its own.
 */
export function withWritingRun<P extends object>(payload: P, run?: string | null): P {
  if ('run' in payload) return payload;
  const writing = run ?? namedRunIdOfCall();
  return writing ? { ...payload, run: writing } : payload;
}

/** One row of an issue's activity, in the caller's transaction when it passes one. */
export async function insertActivityRow(
  values: typeof activityLog.$inferInsert,
  tx: Tx = db,
  run?: string | null,
): Promise<void> {
  const payload = (values.payload ?? {}) as object;
  await tx.insert(activityLog).values({ ...values, payload: withWritingRun(payload, run) });
}

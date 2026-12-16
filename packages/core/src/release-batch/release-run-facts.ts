// What a release run's metadata says of its landing and of an act taken without approval, read where
// the run's part is built (`release-read.ts:runPart`).

import type { ReleaseShippedFailing } from '@forge/contracts/releases';

/** What the recorded landing wrote it shipped failing, whole, or null where it wrote nothing. */
export function shippedFailingOf(metadata: unknown): ReleaseShippedFailing | null {
  const held = (metadata as { shippedFailing?: ReleaseShippedFailing } | null)?.shippedFailing;
  return held && typeof held.sentence === 'string' && Array.isArray(held.criteria) ? held : null;
}

/** When a production act went ahead with no person's approval where one was advised (`unapproved.ts`). */
export function unapprovedOf(metadata: unknown): { at: string } | null {
  const held = (metadata as { unapproved?: { at?: unknown } } | null)?.unapproved;
  return typeof held?.at === 'string' ? { at: held.at } : null;
}

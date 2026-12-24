/**
 * ISS-2144: whether a reconcile-reopened issue goes back to `closed`, decided from EVIDENCE.
 * Silence (no comment, no later verdict at all) is not the test: since the reconcile every issue
 * collected system notices and verdicts, so a silence rule restored 0 of 165 (boot of 05:47Z, 06:35Z).
 * Pure: the SQL in `short-closed-restore.ts` reads the facts, this reads them.
 */

export interface RestoreFacts {
  /** `issues.merged_at` is set. */
  merged: boolean;
  /** Newest-per-criterion `fail` verdicts that stand. */
  standingFails: number;
  /** Newest-per-criterion `short` verdicts at a commit or release build the project holds. */
  heldShorts: number;
  /** Transitions INTO `reopen` (a `reopen`->`reopen` sweep re-entry is not one) after the reconcile's, by anything but the reconcile itself, as `actor_agency`. */
  laterReopenBy: string[];
  /** Comments from the reopen minute on that ask for a reopen, system notices already left out. */
  reopenRequests: number;
  /** `pass` verdicts written after the reopen: someone judged the issue past the reconcile's reading. */
  passesAfterReopen: number;
}

export type RestoreDecision =
  | { kind: 'restore' }
  | { kind: 'stay'; reason: string }
  | { kind: 'drop'; reason: string };

/** The words of a person or agent asking for a reopen; a notice's own text is left out in SQL. */
export const REOPEN_REQUEST_PATTERN =
  '(re-?open|still (broken|fail|not work)|not fixed|doesn.t work|regress)';

export function decideRestore(f: RestoreFacts): RestoreDecision {
  if (!f.merged)
    return { kind: 'drop', reason: 'not merged: nothing landed for the reconcile to have misread' };
  if (f.standingFails > 0) return { kind: 'stay', reason: 'a newest fail stands' };
  if (f.heldShorts > 0) return { kind: 'stay', reason: 'a short stands at a held commit' };
  if (f.laterReopenBy.length > 0)
    return {
      kind: 'stay',
      reason: `reopened again after the reconcile by ${f.laterReopenBy.join(', ')}`,
    };
  if (f.reopenRequests > 0) return { kind: 'stay', reason: 'a comment asks for the reopen' };
  if (f.passesAfterReopen > 0)
    return {
      kind: 'stay',
      reason: 'a pass verdict was written after the reopen: the pipeline owns it',
    };
  return { kind: 'restore' };
}

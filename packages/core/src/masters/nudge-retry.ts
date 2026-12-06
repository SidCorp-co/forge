import {
  MASTER_NUDGE_REFRESH_SECONDS,
  type MasterSinceNudge,
} from '@forge/contracts/master-verdict';

/** How many refresh windows a nudge that started no turn is retried on the same work, then left (ISS-1632). */
const NO_TURN_RETRIES = 3;

/**
 * Only a nudge that never began a pass is asked again, and a bounded while: a pass that began and left
 * the board unchanged ('unreported' included) is not re-run on work nothing has changed (ISS-1632).
 */
export function retryOwed(since: MasterSinceNudge, heldSeconds: number): boolean {
  return since === 'no_turn' && heldSeconds < NO_TURN_RETRIES * MASTER_NUDGE_REFRESH_SECONDS;
}

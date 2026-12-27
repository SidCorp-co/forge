import { agrees } from '../lib/plural.js';
import type { StoppedDeployOwed } from './ports.js';

/** An `on-land` environment that stopped deploying says nothing on its own, so the master is told. */
export function stoppedDeploysLine(stopped: readonly StoppedDeployOwed[] | undefined): string {
  if (!stopped || stopped.length === 0) return '';
  const named = stopped.map(
    (s) =>
      `\`${s.environment}\` (binding ${s.bindingId}, open since ${s.openedAt} after ${s.failures} failed deploys: ${s.failure})`,
  );
  return ` ${stopped.length} environment${agrees(stopped.length, ' that deploys on land has', 's that deploy on land have')} stopped deploying on an open circuit breaker: ${named.join('; ')}. What lands there now is not deployed. Read the failure, put it right, then close the breaker with ${stopped[0]?.closes}, and deploy what landed meanwhile.`;
}

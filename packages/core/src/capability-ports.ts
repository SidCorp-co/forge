// The capabilities module's port, filled at boot by the process entry: Execution sits before Product
// design in modules.json `contexts`, so the report-intake keys the feedback module owns are handed in
// here from its face rather than imported by capabilities.

import { provideCapabilityPorts } from './capabilities/index.js';
import { liveIntakeKeysOf } from './feedback/index.js';

export function provideCapabilityHoldings(): void {
  provideCapabilityPorts({ liveIntakeKeysOf });
}

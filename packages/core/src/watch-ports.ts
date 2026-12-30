// The run log a `workflow_runs` issue watch reads (ISS-2283), composed at the root: the issue kernel
// asks, the integrations adapter reads the connected platform.

import { findRunLogWorkflow, readRunLogSince } from './integrations/index.js';
import { provideWatchRunLogPorts } from './issues/index.js';

export function provideWatchPorts(): void {
  provideWatchRunLogPorts({ findRunLogWorkflow, readRunLogSince });
}

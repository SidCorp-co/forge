// Issue-kernel ports composed at the root: the run log a `workflow_runs` watch reads (ISS-2283), and
// whom a park's own questions are put to (ISS-2282).

import { findRunLogWorkflow, readRunLogSince } from './integrations/index.js';
import { provideParkPartyPort, provideWatchRunLogPorts } from './issues/index.js';
import { openParkWaitsOn, readdressParkQuestions } from './questions/index.js';

export function provideWatchPorts(): void {
  provideWatchRunLogPorts({ findRunLogWorkflow, readRunLogSince });
  provideParkPartyPort({ openParkParties: openParkWaitsOn, readdressParkQuestions });
}

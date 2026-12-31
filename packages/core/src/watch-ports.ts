// Issue-kernel ports composed at the root: the run log a `workflow_runs` watch reads (ISS-2283), and
// whom a park's own questions are put to (ISS-2282).

import { findRunLogWorkflow, readRunLogSince } from './integrations/index.js';
import { provideParkPartyPort, provideWatchRunLogPorts } from './issues/index.js';
import { readDeployMap } from './project-config/index.js';
import { openParkWaitsOn, outsiderAwaitedOf, readdressParkQuestions } from './questions/index.js';

export function provideWatchPorts(): void {
  provideWatchRunLogPorts({
    findRunLogWorkflow,
    readRunLogSince,
    bindingEnvironments: async (projectId) =>
      new Map(
        [...(await readDeployMap(projectId)).environments].map(([id, e]) => [id, e.name] as const),
      ),
  });
  provideParkPartyPort({
    openParkParties: openParkWaitsOn,
    readdressParkQuestions,
    outsiderAwaitedOf,
  });
}

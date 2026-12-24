import {
  endLapsedChangeRequestReleases,
  recoverUnstartedReleaseBatches,
  resumeStrandedFinishes,
} from './release-batch/index.js';
import type { Timer } from './schedules/index.js';

export function releaseBatchTimers(): Timer[] {
  return [
    {
      kind: 'cluster',
      name: 'release-batch-unstarted-recovery',
      cron: '* * * * *',
      run: recoverUnstartedReleaseBatches,
    },
    {
      kind: 'cluster',
      name: 'release-batch-change-request-lapse',
      cron: '23 * * * *',
      run: () => endLapsedChangeRequestReleases(),
    },
    {
      kind: 'cluster',
      name: 'release-batch-finish-resume',
      cron: '* * * * *',
      run: () => resumeStrandedFinishes(),
    },
  ];
}

// ISS-2136: a declared run with no commit, transcript or lease write for 45 min is a suspect and its
// master is told; 30 min on with no answer its declaration ends, the worktree kept. Script logic, no model.

import { reapSilentRuns } from './devices/index.js';
import { logger } from './lib/logger.js';
import type { Timer } from './schedules/index.js';

export const silentRunTimer: Timer = {
  kind: 'cluster',
  name: 'silent-run-reaper',
  cron: '*/5 * * * *',
  run: async () => {
    const r = await reapSilentRuns();
    if (r.suspected + r.cleared + r.ended > 0)
      logger.info(r, 'silent-run-reaper: sweep moved runs');
  },
};

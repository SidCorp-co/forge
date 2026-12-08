// What the box's verdict facts say about a master that failed without a word (ISS-1639, REQ-122
// criteria 1 and 5): its pane is gone while core holds the master live, or its `forge` server
// dropped. Read on every verdict the box asks for, so a failure is opened the first sweep that sees
// it, told once, and cleared the first sweep that sees the master serving again.

import type { MasterFacts } from '@forge/contracts/master-verdict';
import {
  clearMasterFailures,
  openMasterFailure,
  tellStandingMasterFailures,
} from '../devices/index.js';
import type { MasterRecord } from './verdict.js';

const runnerAccepts = (status: string) => status !== 'draining' && status !== 'disabled';

/** What a failed master's own words say, as the owner's notice and the row carry them. */
export const PANE_GONE_DETAIL = 'its pane is gone while core holds the master session live';

/**
 * Open, keep or clear the failures the facts name for the master core holds live on this box
 * (`masterId`, null where it holds none). A pane absent while a restart, a stand-down, an archive or
 * a box taking no work explains it is no failure; nor is one where no master is held.
 */
export async function noteMasterHealth(args: {
  deviceId: string;
  projectId: string;
  masterId: string | null;
  facts: Pick<MasterFacts, 'pane' | 'restarting' | 'standing' | 'terminal' | 'mcpLost'>;
  record: Pick<MasterRecord, 'runnerStatus' | 'exclusive' | 'archivedAt' | 'mcpRestarted'>;
  now?: Date;
}): Promise<void> {
  const { deviceId, projectId, masterId, facts, record } = args;
  const key = { projectId, deviceId };
  const explained =
    facts.restarting !== null ||
    facts.standing !== 'proceed' ||
    record.archivedAt !== null ||
    !runnerAccepts(record.runnerStatus) ||
    record.exclusive ||
    !facts.terminal;
  if (masterId !== null && facts.pane === 'absent' && !explained) {
    await openMasterFailure({
      ...key,
      sessionId: masterId,
      kind: 'pane_dead',
      detail: PANE_GONE_DETAIL,
      ...(args.now ? { now: args.now } : {}),
    });
  } else {
    await clearMasterFailures({ ...key, kind: 'pane_dead' });
  }
  if (masterId !== null && facts.pane === 'alive' && facts.mcpLost) {
    await openMasterFailure({
      ...key,
      sessionId: masterId,
      kind: 'mcp_disconnected',
      detail: facts.mcpLost.detail,
      ...(args.now ? { now: args.now } : {}),
    });
    // the first loss is restarted by the verdict and told to nobody; the owner is told once, when the
    // replacement lost its server too (ISS-1689)
    if (record.mcpRestarted) await tellStandingMasterFailures(args.now);
  } else if (facts.pane === 'alive') {
    // the row stands through the restart, so the replacement's loss reads as a second one
    await clearMasterFailures({ ...key, kind: 'mcp_disconnected' });
  }
}

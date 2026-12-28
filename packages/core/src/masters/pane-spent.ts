import type { MasterFacts, MasterPassModel } from '@forge/contracts/master-verdict';
import { type Said, say } from '@forge/contracts/said';
import { subagentOver } from '../devices/index.js';
import type { MasterJudged, MasterRecord } from './verdict.js';

/** Why a run declared under an ended boot is over, as `devices/run-verdict.ts:bootEnd` ends it (ISS-2284). */
const BOOT_ENDED =
  'declared under a boot this box has since rebooted out of, so its subagent ended with that boot';

/** The runs a pane holds, split by whether core reads each one's subagent as over, and why. */
export function heldRuns(holding: MasterFacts['holding']): { working: string[]; over: Said[] } {
  const working: string[] = [];
  const over: Said[] = [];
  if (holding.kind !== 'these') return { working, over };
  for (const run of holding.runs) {
    const ended = run.bootEnded ? BOOT_ENDED : subagentOver(run.subagent);
    if (ended === null) working.push(run.name);
    else over.push(say('masters.verdict.inherited', { name: run.name, ended }));
  }
  return { working, over };
}

/** Whether the pane is quiet: no pass open, nothing unfinished, idle, and no held run working. */
function paneQuiet(facts: MasterJudged, record: MasterRecord): boolean {
  if (record.passOpen) return false;
  if (facts.idle.children.unfinished.length > 0 || facts.idle.pane?.doing !== 'idle') return false;
  if (facts.holding.kind === 'unknown') return false;
  return heldRuns(facts.holding).working.length === 0;
}

/**
 * Whether a nudge is better a fresh session (REQ-122 BC-3, BC-5): the pane's last pass is over (quiet,
 * its turn ran and ended), or the tier it was placed on is not the tier its next work needs.
 */
export function paneNeedsReplacing(
  facts: MasterJudged,
  record: MasterRecord,
  model: MasterPassModel,
): boolean {
  if (!paneQuiet(facts, record)) return false;
  const spent = facts.nudge.since === 'ran' && facts.turn.kind === 'ended';
  return spent || (!!record.paneModel && record.paneModel !== model);
}

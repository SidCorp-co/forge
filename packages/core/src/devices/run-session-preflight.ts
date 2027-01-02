// The preflight a box's `run declare` asks before it writes its row (ISS-1036), apart from the open.

import { liveMasterSessionId } from '../agent-sessions/index.js';
import { db } from '../db/client.js';
import { refuseHeldTakeForSeqs, refuseLeaseHeldBeforeOpen } from '../issues/index.js';
import { refuseRequirementDrift } from './dispatch-given.js';
import { canonicaliseIssueKeys, readIssueStatuses } from './run-issue-keys.js';
import { declaredRunName } from './run-name.js';
import { runSubject } from './run-request.js';
import { restartsSteps, takenBy } from './run-take.js';

/**
 * The refusals a run session's open would earn on its issues, asked before any run is declared: the
 * box's `run declare` asks this before it writes its row, and opens the session only after (ISS-1036),
 * so the one place a master can be told its dispatch cannot start is here, with the same function
 * the open calls. Nothing is written; it answers the declared issues' numbers, for the lend.
 */
export async function preflightRunSession(args: {
  deviceId: string;
  projectId: string;
  issueKeys: string[];
  requirement?: string;
  requirements?: string[];
  request?: string;
  runName?: string;
  role?: string;
}): Promise<number[]> {
  declaredRunName(args.runName);
  const subject = await runSubject(args);
  if (subject.request || subject.requirements.length > 0) return [];
  const canonical = await canonicaliseIssueKeys(args.projectId, args.issueKeys);
  const statuses = await readIssueStatuses(args.projectId, canonical.seqs);
  const taken = takenBy(canonical, statuses, args.role);
  const { deviceId, projectId, role } = args;
  await refuseHeldTakeForSeqs(projectId, taken.seqs, role);
  // the open refuses a builder on a drifted requirement (givenForRun); asked here so no row is written (FB-1931)
  if (restartsSteps(role)) await refuseRequirementDrift(db, projectId, taken.seqs);
  const masterSessionId = await liveMasterSessionId({ deviceId, projectId });
  const asked = { projectId, deviceId, masterSessionId, keys: taken.keys };
  await refuseLeaseHeldBeforeOpen(db, role ? { ...asked, role } : asked);
  return canonical.seqs;
}

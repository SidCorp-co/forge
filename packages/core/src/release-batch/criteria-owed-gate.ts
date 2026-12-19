import type { ReleaseGateView } from '@forge/contracts/releases';
import { issueDisplayIds } from '../issues/index.js';
import { blocker } from './blocker-kit.js';
import type { ReleaseBlocker, ReleaseBlockerReport } from './blocker-sentences.js';
import { criteriaOwedSentence, draftOwesCriteria } from './record-no-criteria.js';
import { gateViews } from './release-gates.js';
import type { ReleaseOwes } from './release-owes.js';

/**
 * Where the draft's landing is already recorded and only criteria keep its issues open (ISS-1880), the
 * no-production gate says so: its act is adding the criteria, not a record the door now refuses.
 */
async function criteriaOwedOver(
  projectId: string,
  ids: string[],
  blockers: readonly ReleaseBlocker[],
): Promise<ReleaseBlocker[]> {
  if (!blockers.some((b) => b.code === 'NO_RELEASE_GATE')) return [...blockers];
  const owed = await draftOwesCriteria(projectId, ids);
  if (!owed) return [...blockers];
  const shown = await issueDisplayIds(owed);
  const details = {
    criteriaOwed: true,
    issueIds: owed,
    displayIds: owed.map((id) => shown.get(id) ?? id),
    owedSentence: await criteriaOwedSentence(owed),
  };
  return blockers.map((b) => (b.code === 'NO_RELEASE_GATE' ? blocker(b.code, details) : b));
}

/** A draft's gates as the release page shows them, the no-production gate naming criteria where they are owed (ISS-1880). */
export async function draftGates(
  projectId: string,
  ids: string[],
  report: ReleaseBlockerReport,
  admins: readonly string[],
  owes: ReleaseOwes,
): Promise<ReleaseGateView[]> {
  const blockers = await criteriaOwedOver(projectId, ids, report.blockers);
  return gateViews(blockers, report.warnings, admins, owes);
}

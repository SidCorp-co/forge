// The draft among the releases: the roster waiting at the gate, placed and then weighed.

import { holderNames } from '../permissions/index.js';
import { collectReleaseBlockers } from './blockers.js';
import { draftGates } from './criteria-owed-gate.js';
import { draftDecisionRefusal, standingDraftApproval } from './draft-approval.js';
import { readDraftHold } from './draft-hold.js';
import { draftVersionOf } from './draft-version.js';
import { draftNaming } from './naming.js';
import { waitingIssueIds } from './queries.js';
import { recordedButBare } from './record-no-criteria.js';
import { readReleaseOwes } from './release-owes.js';
import type { Part } from './release-read-views.js';
import { decideRosterVersion } from './version-store.js';

export interface DraftPart {
  part: Part;
  /** The attempt the next cut re-cuts, where it re-cuts one. */
  recutOf: string | null;
}

/**
 * The draft placed among the releases: its roster and the version it would wear, its gates, naming
 * and approval left unread until `weighDraft` (ISS-1070). A read that never shows the draft, such as
 * the newest shipped, places it, since the release it re-cuts folds into it, and weighs nothing more.
 */
export async function placeDraft(projectId: string): Promise<DraftPart | null> {
  const waiting = await waitingIssueIds(projectId);
  const owed = new Set(await recordedButBare(projectId, waiting));
  const ids = waiting.filter((id) => !owed.has(id));
  if (ids.length === 0) return null;
  const decision = await decideRosterVersion(projectId, ids);
  return {
    recutOf: 'recutOf' in decision ? decision.recutOf.id : null,
    part: {
      version: draftVersionOf(decision),
      runId: null,
      state: 'draft',
      issueIds: ids,
      openedAt: null,
      releasedAt: null,
      attempts: [],
      approvals: [],
      gates: [],
      verification: null,
      commit: null,
      cuts: [],
      continuedAs: null,
      naming: null,
      mergeSteps: null,
      landedOn: null,
      shippedFailing: null,
      unapproved: null,
      tag: null,
      draftApproval: null,
      draftDecidable: false,
    },
  };
}

/** A placed draft's gates, naming and approval, read onto its part. */
export async function weighDraft(projectId: string, part: Part): Promise<void> {
  const ids = part.issueIds;
  const [report, admins, owes, naming, draftApproval, refused, draftHold] = await Promise.all([
    collectReleaseBlockers(projectId, { issueIds: ids, door: 'batch' }),
    holderNames('project.admin', projectId),
    readReleaseOwes(projectId, ids),
    draftNaming(projectId, part.version),
    standingDraftApproval(projectId, part.version, ids),
    draftDecisionRefusal(projectId, part.version),
    readDraftHold(projectId, ids),
  ]);
  part.draftHold = draftHold;
  part.gates = await draftGates(projectId, ids, report, admins, owes);
  part.naming = naming;
  part.draftApproval = draftApproval;
  part.draftDecidable = refused === null;
}

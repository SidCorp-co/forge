// The draft placed among the releases, then weighed only where a read shows it (ISS-1070).

import { waitingRows } from '../issues/index.js';
import { holderNames } from '../permissions/index.js';
import { collectReleaseBlockers } from './blockers.js';
import { draftGates } from './criteria-owed-gate.js';
import { draftDecisionRefusal, standingDraftApproval } from './draft-approval.js';
import { readDraftHold } from './draft-hold.js';
import { draftVersionOf } from './draft-version.js';
import { draftNaming } from './naming.js';
import { recordedButBareAmong } from './record-no-criteria.js';
import { readReleaseOwes } from './release-owes.js';
import type { Part } from './release-read-views.js';
import { decideRosterVersion } from './version-store.js';

export interface DraftPart {
  part: Part;
  recutOf: string | null;
}

export async function placeDraft(projectId: string): Promise<DraftPart | null> {
  const waiting = (await waitingRows(projectId)).filter((r) => !r.claimed);
  const owed = new Set(await recordedButBareAmong(projectId, waiting));
  const ids = waiting.flatMap((r) => (owed.has(r.id) ? [] : [r.id]));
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

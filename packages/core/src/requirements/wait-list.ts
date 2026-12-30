import type { RequirementStanding, RequirementSummary } from '@forge/contracts/requirements';
import { readsAcrossProjects } from '../db/read-memo.js';
import { listRequirementsAs, listSummariesAs, type RequirementActor } from './read.js';
import { TURN_BEFORE_PROOF } from './standing.js';
import { offerStandings } from './standing-share.js';

// What Needs you reads of a requirement: its wait, and `passing` null where no proof was read (ISS-2304).
export type RequirementWait = Pick<
  RequirementSummary,
  'id' | 'key' | 'title' | 'currentRevision' | 'latestRevision'
> & {
  standing: Pick<
    RequirementStanding,
    'state' | 'attentionGroup' | 'waitingOn' | 'times' | 'touchedAt'
  > & {
    facts: Pick<RequirementStanding['facts'], 'proposedRevision' | 'criteria'> & {
      passing: number | null;
    };
  };
};

const unproven = (r: Pick<RequirementSummary, 'status'>) => TURN_BEFORE_PROOF.has(r.status);

function waitOf(r: RequirementSummary): RequirementWait {
  const { state, attentionGroup, waitingOn, times, touchedAt, facts } = r.standing;
  const { proposedRevision, criteria } = facts;
  return {
    id: r.id,
    key: r.key,
    title: r.title,
    currentRevision: r.currentRevision,
    latestRevision: r.latestRevision,
    standing: {
      state,
      attentionGroup,
      waitingOn,
      times,
      touchedAt,
      facts: { proposedRevision, criteria, passing: unproven(r) ? null : facts.passing },
    },
  };
}

export function listRequirementWaitsAs(
  viewer: RequirementActor,
  projectId: string,
): Promise<RequirementWait[]> {
  // across projects each proof read is one statement for all, which a release's later ask would split
  if (readsAcrossProjects()) return listRequirementsAs(viewer, projectId);
  const waits = () => listSummariesAs(viewer, projectId, true);
  return offerStandings(projectId, waits, (r) => !unproven(r)).then((rows) => rows.map(waitOf));
}

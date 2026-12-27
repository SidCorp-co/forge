// A release decision recorded by the master of a room it voices (ISS-2199, REQ-128). `release_decision`
// is a room session's act (`access.ts:sessionCaller`) and a voiced room has none, so a declared
// decider's go or hold said there reached no door and production waited on it for days. This is the
// master's door for the same act: it names the room and cites the decider's own message in it, and
// every check the session's act makes holds unchanged (`release-decision.ts`): the message is a
// member's own in that room, the speaker holds releases.approve or is declared for the release act by
// chat identity, and the release names one cut version with an approval pending. A speaker who is
// neither is refused by name and nothing is recorded. The audit row names the master as recorder.
// Core writes no word to the room: the master says what it recorded.

import type { SupportMasterReleaseDecisionRequest } from '@forge/contracts/support-channel';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { roomRefusal } from './master-post.js';
import { masterVoiceOf } from './master-voice.js';
import { projectInScope } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';
import { masterReach } from './post-reach.js';
import { decideReleaseFromMessage } from './release-decision.js';

export async function decideReleaseAsMaster(
  actor: { userId: string; projectId: string },
  input: SupportMasterReleaseDecisionRequest,
): Promise<OpsOutcome<unknown>> {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  const { rooms } = await masterReach(actor.projectId, input.rid);
  const at = rooms.find((r) => r.room.rid === input.rid);
  if (!at) return roomRefusal(actor.projectId, input.rid, rooms, 'Nothing was decided.');
  if (!(await masterVoiceOf(at.room))) {
    return no(
      'SUPPORT_RELEASE_DECISION_ROOM_NOT_VOICED',
      '/rid',
      `${input.rid} is no room whose binding carries \`masterVoice\`: its own session records a release decision there (support.release_decision), and this door records none. Nothing was decided`,
    );
  }
  // the master may decide only a release of a project whose room this is, and one it can write to
  const project = await projectInScope(at.room, input.project);
  if (!project.ok) return project;
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(project.value.id));
  const { rid: _rid, ...decision } = input;
  return decideReleaseFromMessage(at.room, decision, { userId: actor.userId });
}

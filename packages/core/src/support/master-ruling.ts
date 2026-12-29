// A ruling recorded by the master of a room it voices (ISS-2354, FB-1750). `owner_forge_act` is a room
// session's act (`access.ts:sessionCaller`) and a voiced room has none, so a project admin's typed ok
// for a production act said there reached no door, and the protected variable it opened stayed
// withheld. This is the master's door for the two ruling acts: it names the room and cites the
// speaker's own message in it, and every check the session's act makes holds unchanged
// (`owner-forge-act.ts`): the message is a member's own in that thread, its writer the owner the
// room's grant names (each writer in an operations room), mapped to their own Forge account, which
// holds project.admin for issue.rule_production and project.write for issue.rule; the environment's
// tier decides which act takes it, and the issue is open. The ruling is written as theirs, a
// person's, so a run reads it as one they wrote on the issue page; the `why` and the room's record
// name the master as recorder. Core writes no word to the room: the master says what it recorded.

import {
  SUPPORT_MASTER_RULING_ACTS,
  type SupportForgeActRequest,
  type SupportMasterRulingRequest,
} from '@forge/contracts/support-channel';
import { RefusalError } from '../lib/refusal.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { roomRefusal } from './master-post.js';
import { masterVoiceOf } from './master-voice.js';
import { projectInScope } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';
import { ownerForgeAct } from './owner-forge-act.js';
import { masterReach } from './post-reach.js';

export async function ruleAsMaster(
  actor: { userId: string; projectId: string },
  input: SupportMasterRulingRequest,
): Promise<OpsOutcome<unknown>> {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  const { rooms } = await masterReach(actor.projectId, input.rid);
  const at = rooms.find((r) => r.room.rid === input.rid);
  if (!at) return roomRefusal(actor.projectId, input.rid, rooms, 'Nothing was recorded.');
  if (!(await masterVoiceOf(at.room))) {
    return no(
      'SUPPORT_RULING_ROOM_NOT_VOICED',
      '/rid',
      `${input.rid} is no room whose binding carries \`masterVoice\`: its own session records a ruling there (support.owner_forge_act, act ${input.act}), and this door records none. Nothing was recorded`,
    );
  }
  // the master may record only on a project whose room this is, and one it can write to
  const project = await projectInScope(at.room, input.project);
  if (!project.ok) return project;
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(project.value.id));
  const { rid: _rid, ...ruling } = input;
  return ownerForgeAct(at.room, ruling, { userId: actor.userId });
}

const RULING_ACTS = new Set<string>(SUPPORT_MASTER_RULING_ACTS);

/**
 * The session's refusal of a ruling act to a caller holding no room session, a master's (ISS-2354):
 * led by the master's own door and the call it makes, filled from the act it tried, the room left
 * for it to name. Any other refusal or act is passed on unchanged.
 */
export function rulingRefusalForMaster(
  err: unknown,
  projectId: string,
  act: { action: string },
): unknown {
  if (!(err instanceof RefusalError) || act.action !== 'owner_forge_act') return err;
  const input = act as Partial<SupportForgeActRequest>;
  if (!input.act || !RULING_ACTS.has(input.act)) return err;
  const fields = JSON.stringify({
    thread: input.thread,
    message: input.message,
    project: input.project,
    act: input.act,
    item: input.item,
    ruling: input.ruling ?? { act: '<the act, in their words>', environment: '<environment>' },
  });
  const call = `POST /api/projects/${projectId}/support/master-rulings { "rid": "<the room you voice>", ${fields.slice(1)}`;
  const lead = `a master voicing the room records ${input.act} with its own door, citing the same message: ${call}.`;
  return new RefusalError(
    err.refusals.map((r) =>
      r.code === 'SUPPORT_NOT_THE_ROOM_SESSION' ? { ...r, detail: `${lead} ${r.detail}` } : r,
    ),
    err.fallbackCode,
  );
}

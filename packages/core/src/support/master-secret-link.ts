// A master's ask for a credential in a room it voices (ISS-2095, FB-1492): the room session's
// `secret_link`, run for one slot of the master's own project or of another the room's binding names
// and it may write to. No value is read or answered here; the ask records whose master made it, so
// the fill is carried back to that master (`secret-receipts.ts`, `master-voice-notes.ts`).

import type { ActorAgency } from '@forge/contracts/permissions';
import type { SupportMasterSecretLinkRequest } from '@forge/contracts/support-channel';
import {
  actorFor,
  can,
  isMasterCredential,
  permissionFactsOf,
  projectResource,
  requireCan,
} from '../permissions/index.js';
import { listProjectHeads } from '../projects/index.js';
import { masterReach, roomRefusal } from './master-post.js';
import { mastersOfVoicedRoom, masterVoiceOf } from './master-voice.js';
import { projectInScope } from './ops-scope.js';
import { no, type Outcome } from './outcome.js';
import { type SecretLink, secretLink } from './secret-link.js';

const NOTHING = 'Nothing was made.';

export async function secretLinkAsMaster(
  actor: { userId: string; projectId: string; agency: ActorAgency },
  input: SupportMasterSecretLinkRequest,
): Promise<Outcome<SecretLink>> {
  const resource = projectResource(actor.projectId);
  await requireCan(actorFor(actor.userId), 'project.write', resource);
  const facts = await permissionFactsOf(actor.userId, actor.projectId);
  if (!isMasterCredential(facts, actor.agency)) {
    return no(
      'SUPPORT_SECRET_NOT_A_MASTER',
      '',
      `this door is a project master's (an agent's credential). A person enters or replaces a secret on the project's Secrets page (Settings, Secrets). ${NOTHING}`,
    );
  }
  const { rid, project: named, ...ask } = input;
  const { rooms } = await masterReach(actor.projectId, rid);
  const at = rooms.find((r) => r.room.rid === rid);
  if (!at) return roomRefusal(actor.projectId, rid, rooms, NOTHING);
  const terms = await masterVoiceOf(at.room);
  if (!terms) {
    return no(
      'SUPPORT_SECRET_ROOM_NOT_VOICED',
      '/rid',
      `${rid} is not a room this project's master voices (its binding carries no \`masterVoice\`): the room's own session asks there with support.secret_link. ${NOTHING}`,
    );
  }
  const ids = await mastersOfVoicedRoom(at.room, terms);
  const heads = await listProjectHeads(ids);
  const own = heads.find((h) => h.id === actor.projectId);
  const target = named === undefined ? own : heads.find((h) => h.slug === named);
  const allowed =
    target !== undefined &&
    own !== undefined &&
    (target.id === own.id ||
      (await can(actorFor(actor.userId), 'project.write', projectResource(target.id))));
  if (!target || !allowed) {
    return no(
      'SUPPORT_SECRET_PROJECT_NOT_ALLOWED',
      '/project',
      `a master asks for a slot of its own project, or of one this room's binding names in masterVoice.projects that it may write to; ${named === undefined ? 'its own project is not one of this room\u2019s' : `${named} is neither`}. This room's projects are ${heads.map((h) => h.slug).join(', ')}. ${NOTHING}`,
    );
  }
  const project = await projectInScope(at.room, target.slug);
  if (!project.ok) return project;
  return secretLink(at.room, ask, { projectId: actor.projectId, project: project.value });
}

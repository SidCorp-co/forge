// The room session's `secret_link` for a room's master, asked under its own project (ISS-2095, ISS-2430).
import type { ActorAgency } from '@forge/contracts/permissions';
import { SECRET_WRITE_HOURS_DEFAULT_BOUND } from '@forge/contracts/support';
import type { SupportMasterSecretLinkRequest } from '@forge/contracts/support-channel';
import { visiblePeerProjects } from '../ecosystem/index.js';
import {
  actorFor,
  can,
  isMasterCredential,
  permissionFactsOf,
  projectResource,
  requireCan,
} from '../permissions/index.js';
import { readEffectivePolicy } from '../project-config/index.js';
import { listProjectHeads } from '../projects/index.js';
import { roomRefusal } from './master-post.js';
import { mastersOfVoicedRoom, masterVoiceOf } from './master-voice.js';
import { projectInScope } from './ops-scope.js';
import { no, type Outcome } from './outcome.js';
import { masterReach } from './post-reach.js';
import { type MasterAsk, type SecretLink, secretLink } from './secret-link.js';

const NOTHING = 'Nothing was made.';

async function secretWriteMaxHours(projectId: string): Promise<number> {
  const policy = await readEffectivePolicy(projectId);
  return policy?.document.secrets?.writeMaxHours ?? SECRET_WRITE_HOURS_DEFAULT_BOUND;
}

async function lifetimeAndGrant(
  target: { id: string; slug: string },
  input: Pick<SupportMasterSecretLinkRequest, 'hours' | 'grant' | 'presign' | 'kind'>,
): Promise<Outcome<Pick<MasterAsk, 'minutes' | 'grant'>>> {
  const { hours, grant } = input;
  if (hours === undefined && grant === undefined) return { ok: true, value: {} };
  if (input.kind === 'integration') {
    return no(
      'SUPPORT_SECRET_SLOT_NOT_GRANTABLE',
      hours === undefined ? '/grant' : '/hours',
      `an integration's credential is written at its connection, outside ${target.slug}'s credential audit, so it takes neither \`hours\` nor \`grant\`: ask for it without them. ${NOTHING}`,
    );
  }
  if (hours !== undefined) {
    if (input.presign !== true) {
      return no(
        'SUPPORT_SECRET_HOURS_NEED_PRESIGN',
        '/hours',
        `\`hours\` is how long a write address lasts, and none is asked for: send \`presign: true\` with it, or \`grant\` alone for the peer project to write when ready. ${NOTHING}`,
      );
    }
    const bound = await secretWriteMaxHours(target.id);
    if (hours > bound) {
      return no(
        'SUPPORT_SECRET_WRITE_HOURS_PAST_BOUND',
        '/hours',
        `${target.slug}'s policy lets a write address last at most ${bound} hours (\`secrets.writeMaxHours\`, PUT /api/projects/${target.id}/policy by a project admin). Ask for ${bound} or fewer, or grant the peer project instead. ${NOTHING}`,
      );
    }
  }
  const minutes = hours === undefined ? {} : { minutes: hours * 60 };
  if (grant === undefined) return { ok: true, value: minutes };
  const peers = await visiblePeerProjects(target.id);
  const peer = peers.find((p) => p.slug === grant);
  if (!peer) {
    return no(
      'SUPPORT_SECRET_GRANT_NOT_A_PEER',
      '/grant',
      `${grant} is no project an ecosystem shows ${target.slug} as a peer, so it cannot be granted a write of its slots. Its peers are ${peers.map((p) => p.slug).join(', ') || 'none'} (GET /api/projects/${target.id}/ecosystems); an ecosystem membership links another. ${NOTHING}`,
    );
  }
  return { ok: true, value: { ...minutes, grant: { id: peer.id, slug: peer.slug } } };
}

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
      `this door is a project master's (an agent's credential). A person enters or replaces a secret under Variables & Secrets in the project's settings. ${NOTHING}`,
    );
  }
  const { rid, project: named, hours, grant, ...ask } = input;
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
  const more = await lifetimeAndGrant(target, {
    hours,
    grant,
    presign: ask.presign,
    kind: ask.kind,
  });
  if (!more.ok) return more;
  return secretLink(at.room, ask, {
    projectId: actor.projectId,
    userId: actor.userId,
    project: project.value,
    ...more.value,
  });
}

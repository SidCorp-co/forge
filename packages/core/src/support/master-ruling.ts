// The master's door for a ruling said in a room it reaches, voiced or not (ISS-2418 c3), under the session act's checks (ISS-2354, FB-1750).

import {
  SUPPORT_MASTER_RULING_ACTS,
  type SupportForgeActRequest,
  type SupportMasterRulingRequest,
} from '@forge/contracts/support-channel';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { RefusalError } from '../lib/refusal.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { roomRefusal } from './master-post.js';
import { projectInScope } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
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
  const project = await projectInScope(at.room, input.project);
  if (!project.ok) return project;
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(project.value.id));
  const { rid: _rid, ...ruling } = input;
  return ownerForgeAct(at.room, ruling, { userId: actor.userId });
}

const RULING_ACTS = new Set<string>(SUPPORT_MASTER_RULING_ACTS);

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
    ...(input.act === 'testing_profile.declare'
      ? { testing: input.testing ?? { environment: '<environment>', actors: {} } }
      : {
          ruling: input.ruling ?? {
            act: '<the act, in their words>',
            environment: '<environment>',
          },
        }),
  });
  const call = `POST /api/projects/${projectId}/support/master-rulings { "rid": "<the room it was said in>", ${fields.slice(1)}`;
  const lead = `In a room your project reaches, record ${input.act} at your own door, citing the same message: ${call}.`;
  return new RefusalError(
    err.refusals.map((r) =>
      r.code === 'SUPPORT_NOT_THE_ROOM_SESSION' ? { ...r, detail: `${lead} ${r.detail}` } : r,
    ),
    err.fallbackCode,
  );
}

export async function imageRefusalForMaster(
  err: unknown,
  projectId: string,
  act: { action: string; message?: string | undefined; n?: number | undefined },
): Promise<unknown> {
  if (!(err instanceof RefusalError) || act.action !== 'image') return err;
  const { rooms } = await masterReach(projectId, undefined);
  const [at] = act.message
    ? await db
        .select({ thread: supportActions.thread, rid: supportRooms.rid })
        .from(supportActions)
        .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
        .where(
          and(
            inArray(
              supportActions.roomId,
              rooms.map((r) => r.room.id),
            ),
            eq(supportActions.kind, 'message_in'),
            eq(supportActions.externalId, act.message),
          ),
        )
        .limit(1)
    : [];
  const call = `GET /api/projects/${projectId}/support/master-posts/threads/${at?.thread ?? '<thread>'}/images?rid=${at?.rid ?? '<room>'}&message=${act.message ?? '<message id>'}&n=${act.n ?? 1}`;
  const lead = `A master opens a member's picture with ${call}; this door serves the room's own session.`;
  return new RefusalError(
    err.refusals.map((r) =>
      r.code === 'SUPPORT_NOT_THE_ROOM_SESSION' ? { ...r, detail: `${lead} ${r.detail}` } : r,
    ),
    err.fallbackCode,
  );
}

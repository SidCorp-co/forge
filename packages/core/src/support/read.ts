// What Forge shows of a support group or an operations room (REQ-75 BC-18): its rooms with their
// session, and the newest actions taken in one, oldest first. Inputs and outputs were stored scrubbed.

import {
  SUPPORT_DELIVERY_PATHS,
  SUPPORT_LATENCY_WINDOW,
  SUPPORT_ROOM_THREADS_LISTED,
  type SupportActionAnswer,
  type SupportActionView,
  type SupportApiView,
  type SupportLatencyView,
  type SupportRoomView,
} from '@forge/contracts/support';
import { sessionStatusesByIds } from '../agent-sessions/index.js';
import { feedbackKeysOf } from '../feedback/index.js';
import { readSupportApis } from '../integrations/support-api/index.js';
import { requireDeclaredOn } from '../permissions/index.js';
import { answersOfMessages, filingOf } from './action-answers.js';
import { latencySamples } from './delivery.js';
import { answersOfConfig, grantsOf, readersOfConfig, supportConfigOf } from './grants.js';
import { roomHealth } from './health.js';
import { roleOfRoom } from './ops-role.js';
import { sharedRoomsOf } from './post-reach.js';
import { recentThreadsNamed } from './room-reads.js';
import { heldRoomsOfProject } from './rooms.js';
import { percentile } from './rules.js';
import {
  type ActionRow,
  type ActionsFilter,
  actionsOfRoom,
  recentThreads,
  roomById,
} from './store.js';
import { projectThreadOfRoom } from './thread.js';

const ACTIONS_SHOWN = 500;

export async function projectHoldsRoom(
  projectId: string,
  room: { id: string; projectId: string },
): Promise<boolean> {
  if (room.projectId === projectId) return true;
  return (await sharedRoomsOf(projectId)).some((r) => r.id === room.id);
}

export async function supportRoomsOf(
  viewer: string,
  projectId: string,
): Promise<SupportRoomView[]> {
  await requireDeclaredOn(projectId, viewer, 'project.read');
  // a released room is no room the project holds (ISS-933)
  // with the shared operations rooms another project binds, where this project posts in its own thread (ISS-1439)
  const rooms = [...(await heldRoomsOfProject(projectId)), ...(await sharedRoomsOf(projectId))];
  if (rooms.length === 0) return [];
  const statusOf = await sessionStatusesByIds(
    rooms.flatMap((r) => (r.sessionId ? [r.sessionId] : [])),
  );
  const supportApis = await supportApisView(projectId);
  return Promise.all(
    rooms.map(async (r) => {
      const session = r.sessionId ? statusOf.get(r.sessionId) : undefined;
      const config = await supportConfigOf(r);
      const { health, name } = await roomHealth(r);
      return {
        id: r.id,
        projectId: r.projectId,
        bindingId: r.bindingId,
        rid: r.rid,
        kind: r.kind,
        scope: r.scope,
        role: r.kind === 'operations' ? await roleName(r) : null,
        sessionId: r.sessionId,
        sessionStatus: session?.status ?? null,
        resident: session?.status === 'running' || session?.runtimeState === 'awaiting_input',
        principalUserId: r.principalUserId,
        supportApis,
        name,
        readers: readersOfConfig(r, config),
        answers: answersOfConfig(r, config),
        // what the room holds, the default where its binding names no grant (ISS-1243)
        grants: grantsOf(config),
        health,
        threads: (await recentThreads(r.id, 1000)).length,
        recentThreads: (await recentThreadsNamed(r.id, SUPPORT_ROOM_THREADS_LISTED)).map((t) => ({
          ...t,
          lastAt: t.lastAt.toISOString(),
        })),
        projectThread: await projectThreadOfRoom(r, projectId),
        reportThread: r.reportThread,
        reportThreadBy: r.reportThreadBy,
        latency: latencyOf(await latencySamples(r.id, SUPPORT_LATENCY_WINDOW)),
        createdAt: r.createdAt.toISOString(),
      };
    }),
  );
}

/**
 * Every support API the project grants, each with its tools or the fault that keeps the door from
 * calling it: one that does not parse is shown with why, never dropped from the list.
 */
async function supportApisView(projectId: string): Promise<SupportApiView[]> {
  return (await readSupportApis(projectId)).map((r) =>
    r.ok
      ? {
          bindingId: r.api.bindingId,
          name: r.api.name,
          tools: r.api.tools.map((t) => ({ name: t.name, kind: t.kind })),
          fault: null,
        }
      : { bindingId: r.bindingId, name: r.name, tools: [], fault: r.fault },
  );
}

/** The role an operations room's bot answers under, by name; null where it carries none it can read. */
async function roleName(room: Parameters<typeof roleOfRoom>[0]): Promise<string | null> {
  const role = await roleOfRoom(room);
  return role.ok ? role.value.name : null;
}

/** p50 and p95 of the samples, overall and by how each message reached the session. */
export function latencyOf(samples: { ms: number; path: string | null }[]): SupportLatencyView {
  const stats = (ms: number[]) => ({
    measured: ms.length,
    p50Ms: percentile(ms, 50),
    p95Ms: percentile(ms, 95),
  });
  const byPath = Object.fromEntries(
    SUPPORT_DELIVERY_PATHS.map((p) => [
      p,
      stats(samples.filter((s) => s.path === p).map((s) => s.ms)),
    ]),
  ) as SupportLatencyView['byPath'];
  return { ...stats(samples.map((s) => s.ms)), byPath };
}

function viewOf(
  row: ActionRow,
  keys: Map<string, { key: string; project: string }>,
  answers: ReadonlyMap<string, SupportActionAnswer>,
): SupportActionView {
  const item = row.feedbackId ? keys.get(row.feedbackId) : undefined;
  return {
    id: row.id,
    kind: row.kind,
    thread: row.thread,
    conversationId: row.conversationId,
    actor: { kind: row.actorKind, account: row.actorKey, label: row.actorLabel },
    tool: row.tool,
    input: row.input,
    output: row.output,
    feedbackKey: item?.key ?? null,
    feedbackProject: item?.project ?? null,
    turn: row.sessionId && row.turnId ? { sessionId: row.sessionId, id: row.turnId } : null,
    at: row.createdAt.toISOString(),
    answer: answers.get(row.id) ?? null,
    filing: filingOf(row),
  };
}

/**
 * A room's newest actions inside the window and filter, oldest first, with the `limit` they were cut
 * at and `truncated` when older ones that match were left out (ISS-1215, ISS-2288 c183); null when the
 * project holds no such room.
 */
export async function supportActionsOf(
  viewer: string,
  projectId: string,
  roomId: string,
  window: ActionsFilter = {},
): Promise<{ actions: SupportActionView[]; limit: number; truncated: boolean } | null> {
  await requireDeclaredOn(projectId, viewer, 'project.read');
  const room = await roomById(roomId);
  if (!room || !(await projectHoldsRoom(projectId, room))) return null;
  const { rows, cut } = await actionsOfRoom(room.id, ACTIONS_SHOWN, window);
  const ids = [...new Set(rows.flatMap((r) => (r.feedbackId ? [r.feedbackId] : [])))];
  // an item a followed project holds is read where it was filed, never within the room's project
  // alone (ISS-1243)
  const keys = await feedbackKeysOf(ids);
  const answers = await answersOfMessages(room.rid, rows);
  return {
    actions: rows.map((r) => viewOf(r, keys, answers)),
    limit: ACTIONS_SHOWN,
    truncated: cut,
  };
}

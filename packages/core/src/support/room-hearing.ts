import { operationsCovers, scopeOfOperationsRoom } from '@forge/contracts/support-operations';
import { listActiveBindingsForProvider } from '../integrations/index.js';
import {
  buildRoutes,
  fetchBotMembership,
  fetchBotRoomActivity,
  fetchRoomMessagesSince,
  isHistoryFailure,
  type Route,
  resolveRoomPostAuth,
  rocketChatManager,
} from '../integrations/rocketchat/index.js';
import { logger } from '../lib/logger.js';
import { backfillRoom } from './backfill.js';
import { outsideRoom } from './backfill-failure.js';
import { REPLAY_WINDOW_MS } from './replay.js';
import { lastMemberMessageOn } from './replay-store.js';
import { noteReadRoom, noteUnreadRoom } from './room-unread.js';
import { ensureSupportRoom } from './rooms.js';

// Whatever the stream handed over, each bound room is read back within a sweep (ISS-2327).
export const HEARING_OVERLAP_MS = 5 * 60_000;
const TEAM_COUNT = 100;

interface Heard {
  activity: string | null | 'stale';
  readAt: Date;
}

const heard = new Map<string, Heard>();
let running: Promise<void> | null = null;
let again = false;

export function resetHearingForTest(): void {
  heard.clear();
}

export function owedAfterRedial(connectionId: string): void {
  for (const [key, h] of heard) {
    if (key.startsWith(`${connectionId}:`)) h.activity = 'stale';
  }
}

export async function forgetRoomsOfProject(projectId: string): Promise<void> {
  for (const { binding } of await listActiveBindingsForProvider('rocketchat')) {
    if (binding.projectId !== projectId) continue;
    for (const key of heard.keys()) {
      if (key.startsWith(`${binding.connectionId}:`)) heard.delete(key);
    }
  }
}

export function hearBoundRooms(now = new Date()): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await sweep(now);
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

async function sweep(now: Date): Promise<void> {
  const pairs = await listActiveBindingsForProvider('rocketchat');
  const connections = new Set(
    pairs.filter((p) => p.connection.active).map((p) => p.binding.connectionId),
  );
  for (const connectionId of connections) {
    await hearConnection(connectionId, now).catch((err) =>
      logger.error({ err, connectionId }, 'support: hearing the rooms of a connection failed'),
    );
  }
}

async function hearConnection(connectionId: string, now: Date): Promise<void> {
  const auth = await resolveRoomPostAuth(connectionId, { sweep: 'hearing' });
  if (!auth) return;
  const [activity, routes] = await Promise.all([
    fetchBotRoomActivity(auth),
    buildRoutes(connectionId),
  ]);
  for (const [rid, route] of routes) {
    await hearRoom(connectionId, auth, activity, [route, ...route.shared], rid, now).catch((err) =>
      logger.error({ err, connectionId, rid }, 'support: hearing a bound room failed'),
    );
  }
}

type Auth = NonNullable<Awaited<ReturnType<typeof resolveRoomPostAuth>>>;

async function hearRoom(
  connectionId: string,
  auth: Auth,
  activity: Map<string, string | null> | null,
  routes: readonly Route[],
  rid: string,
  now: Date,
): Promise<void> {
  const key = `${connectionId}:${rid}`;
  const last = heard.get(key);
  const listed = activity === null ? null : activity.has(rid);
  const stamp = activity?.get(rid) ?? null;
  if (listed && stamp !== null && last?.activity === stamp) return;
  const since = last
    ? new Date(last.readAt.getTime() - HEARING_OVERLAP_MS)
    : (await lastMemberMessageOn(rid))
      ? undefined
      : new Date(now.getTime() - REPLAY_WINDOW_MS);
  const answered = routes.filter((r) => r.support || r.operations || r.voiced);
  let read = true;
  if (answered.length > 0) {
    for (const route of answered) {
      const room = await ensureSupportRoom({
        projectId: route.projectId,
        bindingId: route.bindingId,
        connectionId,
        rid,
        room:
          route.operations && operationsCovers(route.operations, rid)
            ? { kind: 'operations', scope: scopeOfOperationsRoom(route.operations, rid) }
            : { kind: 'support', support: route.support ?? {} },
      });
      const taken = await backfillRoom(room, now, {
        ...(since ? { since } : {}),
        quiet: Boolean(last),
      });
      if (taken === null) read = false;
    }
  } else {
    read = await hearTeamRoom(connectionId, auth, routes[0] as Route, rid, since, now);
  }
  if (!read) return;
  // a public group reads without the bot in it, and then nothing said there is answered
  if (listed === false) {
    const membership = await fetchBotMembership(auth, rid);
    if (membership.state === 'not-member') {
      for (const route of routes) {
        await noteUnreadRoom(
          { projectId: route.projectId, connectionId, rid },
          { failed: true, kind: 'not-in-room', refusals: [] },
          outsideRoom,
          now,
        );
      }
      return;
    }
  }
  heard.set(key, { activity: stamp, readAt: now });
}

async function hearTeamRoom(
  connectionId: string,
  auth: Auth,
  route: Route,
  rid: string,
  since: Date | undefined,
  now: Date,
): Promise<boolean> {
  const floor = new Date(now.getTime() - REPLAY_WINDOW_MS);
  const got = await fetchRoomMessagesSince(auth, rid, {
    count: TEAM_COUNT,
    oldest: (since && since > floor ? since : floor).toISOString(),
  });
  const room = { projectId: route.projectId, connectionId, rid };
  if (isHistoryFailure(got)) {
    await noteUnreadRoom(room, got, undefined, now);
    return false;
  }
  noteReadRoom(room);
  await rocketChatManager.catchUp(connectionId, rid, got);
  return true;
}

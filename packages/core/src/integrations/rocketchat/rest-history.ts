import { type ChatReadRefusal, type HistoryFailure, historyFailureOf } from './history-failure.js';
import type { RocketChatRestAuth } from './rest-client.js';
import { rcGet, rcGetAnswer } from './rest-get.js';
import { mapMessages, type RawRestMessage, type RocketChatRestMessage } from './rest-message.js';

// A room's type never changes: the endpoint that answered is remembered, so no probe fails twice.
type RoomEndpoints = readonly [string, string, string];
const HISTORY_ENDPOINTS: RoomEndpoints = ['channels.history', 'groups.history', 'im.history'];
const MESSAGES_ENDPOINTS: RoomEndpoints = ['channels.messages', 'groups.messages', 'im.messages'];
const endpointByRoom = new Map<string, string>();

async function readRawMessages(
  auth: RocketChatRestAuth,
  endpoints: RoomEndpoints,
  params: Record<string, string> & { roomId: string },
): Promise<unknown[] | HistoryFailure> {
  const key = `${endpoints[0]} ${params.roomId}`;
  const cached = endpointByRoom.get(key);
  const order = cached ? [cached, ...endpoints.filter((e) => e !== cached)] : endpoints;
  const refusals: ChatReadRefusal[] = [];
  for (const endpoint of order) {
    const got = await rcGetAnswer(auth, endpoint, params);
    if (!('body' in got)) {
      refusals.push(got);
      continue;
    }
    const raw = got.body.messages;
    if (Array.isArray(raw)) {
      endpointByRoom.set(key, endpoint);
      return raw;
    }
    refusals.push({ status: 200 });
  }
  return historyFailureOf(refusals);
}

export async function fetchRoomHistory(
  auth: RocketChatRestAuth,
  rid: string,
  opts: { count: number; before?: string | undefined },
): Promise<RocketChatRestMessage[] | HistoryFailure> {
  const params = {
    roomId: rid,
    count: String(opts.count),
    ...(opts.before ? { latest: opts.before } : {}),
  };
  const raw = await readRawMessages(auth, HISTORY_ENDPOINTS, params);
  return Array.isArray(raw) ? mapMessages(raw as RawRestMessage[], auth.serverUrl) : raw;
}

export async function fetchRawRoomHistory(
  auth: RocketChatRestAuth,
  rid: string,
  opts: { count: number; oldest: string; latest?: string },
): Promise<unknown[] | HistoryFailure> {
  return readRawMessages(auth, HISTORY_ENDPOINTS, {
    roomId: rid,
    count: String(opts.count),
    oldest: opts.oldest,
    ...(opts.latest ? { latest: opts.latest } : {}),
  });
}

export async function fetchMessagesBeside(
  auth: RocketChatRestAuth,
  rid: string,
  ts: string,
  side: 'before' | 'after',
  count: number,
): Promise<RocketChatRestMessage[] | null> {
  const raw = await readRawMessages(auth, MESSAGES_ENDPOINTS, {
    roomId: rid,
    count: String(count),
    query: JSON.stringify({ ts: { [side === 'after' ? '$gt' : '$lt']: { $date: ts } } }),
    sort: JSON.stringify({ ts: side === 'after' ? 1 : -1 }),
  });
  return Array.isArray(raw) ? mapMessages(raw as RawRestMessage[], auth.serverUrl) : null;
}

export async function fetchBotRoomActivity(
  auth: RocketChatRestAuth,
): Promise<Map<string, string | null> | null> {
  const body = await rcGet(auth, 'rooms.get', {});
  const raw = (body as { update?: unknown } | null)?.update;
  if (!Array.isArray(raw)) return null;
  const rooms = new Map<string, string | null>();
  for (const r of raw as { _id?: unknown; lm?: unknown; _updatedAt?: unknown }[]) {
    if (typeof r?._id !== 'string') continue;
    const at = typeof r.lm === 'string' ? r.lm : r._updatedAt;
    rooms.set(r._id, typeof at === 'string' ? at : null);
  }
  return rooms;
}

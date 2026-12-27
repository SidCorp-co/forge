// What a room missed while nothing answered it (ISS-933): its recent history, read in the shape the
// message stream carries, so a message replayed into a room is handled exactly as a live one is.

import { parseStreamMessage, type RocketChatIncomingMessage } from './ddp-client.js';
import { type HistoryFailure, isHistoryFailure } from './history-failure.js';
import { fetchRawRoomHistory, type RocketChatRestAuth } from './rest-client.js';

/**
 * Up to `count` most recent messages of a room newer than `oldest` (ISO), oldest first, with their
 * mentions, thread, quote and bot mark; the failure where the room cannot be read.
 */
export async function fetchRoomMessagesSince(
  auth: RocketChatRestAuth,
  rid: string,
  opts: { count: number; oldest: string; latest?: string },
): Promise<RocketChatIncomingMessage[] | HistoryFailure> {
  const raw = await fetchRawRoomHistory(auth, rid, opts);
  if (isHistoryFailure(raw)) return raw;
  return raw
    .map((m) => parseStreamMessage({ rid, ...(m as Record<string, unknown>) }, auth.serverUrl))
    .filter((m): m is RocketChatIncomingMessage => m !== null)
    .sort((a, b) => (a.ts ?? '').localeCompare(b.ts ?? ''));
}

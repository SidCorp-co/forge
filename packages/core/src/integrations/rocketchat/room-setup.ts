// The chat server calls a room is set up with (ISS-2327). The probe line is a marker and an id, no
// words: it proves the bot's own stream hands a room's messages to core.

import { describeHistoryFailure, historyFailureOf } from './history-failure.js';
import type { RocketChatRestAuth } from './rest-client.js';
import { rcGetAnswer } from './rest-get.js';
import { rcSend } from './room-media.js';

const PROBE_MARK = 'forge-probe:';
const PROBE_LINE = /^forge-probe:([0-9a-f-]{36})$/;

/** The id a probe line carries, or null for any other text. */
export const probeIdOf = (text: string): string | null => PROBE_LINE.exec(text)?.[1] ?? null;

export type ChatStep<T> = ({ ok: true } & T) | { ok: false; why: string };

async function send(
  auth: RocketChatRestAuth,
  path: string,
  payload: Record<string, unknown>,
): Promise<ChatStep<{ body: Record<string, unknown> }>> {
  const res = await rcSend(auth, path, payload);
  if ('failed' in res) return { ok: false, why: res.failed };
  if (res.status >= 200 && res.status < 300 && res.body && res.body.success !== false) {
    return { ok: true, body: res.body };
  }
  const said = [res.body?.errorType, res.body?.error]
    .filter((v) => typeof v === 'string' && v.length > 0)
    .join(': ');
  return { ok: false, why: `${said || 'no reason given'} (HTTP ${res.status})` };
}

export async function findChatAccount(
  auth: RocketChatRestAuth,
  username: string,
): Promise<ChatStep<{ userId: string }>> {
  const got = await rcGetAnswer(auth, 'users.info', { username });
  if (!('body' in got)) {
    return { ok: false, why: describeHistoryFailure(historyFailureOf([got])) };
  }
  const id = (got.body.user as { _id?: unknown } | undefined)?._id;
  return typeof id === 'string' ? { ok: true, userId: id } : { ok: false, why: 'no such account' };
}

/** A private group holding the bot alone, its creator. */
export async function createPrivateGroup(
  auth: RocketChatRestAuth,
  name: string,
): Promise<ChatStep<{ rid: string }>> {
  const made = await send(auth, 'groups.create', { name });
  if (!made.ok) return made;
  const rid = (made.body.group as { _id?: unknown } | undefined)?._id;
  return typeof rid === 'string'
    ? { ok: true, rid }
    : { ok: false, why: 'the chat server answered no group id' };
}

export async function inviteToGroup(
  auth: RocketChatRestAuth,
  rid: string,
  userId: string,
): Promise<ChatStep<object>> {
  const out = await send(auth, 'groups.invite', { roomId: rid, userId });
  return out.ok ? { ok: true } : out;
}

export async function postProbeLine(
  auth: RocketChatRestAuth,
  rid: string,
  probeId: string,
): Promise<ChatStep<{ messageId: string }>> {
  const out = await send(auth, 'chat.postMessage', {
    roomId: rid,
    text: `${PROBE_MARK}${probeId}`,
  });
  if (!out.ok) return out;
  const id = (out.body.message as { _id?: unknown } | undefined)?._id;
  return typeof id === 'string'
    ? { ok: true, messageId: id }
    : { ok: false, why: 'the chat server answered no message id' };
}

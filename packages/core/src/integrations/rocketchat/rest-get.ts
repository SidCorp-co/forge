// One GET as the bot (ISS-2327): the body, or what the server said where it gave none.

import { guardedFetch } from '../../lib/public-egress.js';
import { type ChatReadRefusal, refusalOf } from './history-failure.js';
import type { RocketChatRestAuth } from './rest-client.js';

export const FETCH_TIMEOUT_MS = 8000;

export const apiBase = (auth: RocketChatRestAuth) => `${auth.serverUrl.replace(/\/+$/, '')}/api/v1`;

type GetAnswer = { body: Record<string, unknown> } | ChatReadRefusal;

/** A GET as the bot, with what the server answered where it gave no body to read. */
export async function rcGetAnswer(
  auth: RocketChatRestAuth,
  path: string,
  params: Record<string, string>,
): Promise<GetAnswer> {
  const qs = new URLSearchParams(params).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await guardedFetch(`${apiBase(auth)}/${path}?${qs}`, {
      headers: {
        'X-Auth-Token': auth.authToken,
        'X-User-Id': auth.userId,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && body && body.success !== false) return { body };
    return refusalOf(res.status, body);
  } catch {
    return refusalOf(null);
  } finally {
    clearTimeout(timer);
  }
}

export async function rcGet(
  auth: RocketChatRestAuth,
  path: string,
  params: Record<string, string>,
): Promise<Record<string, unknown> | null> {
  const got = await rcGetAnswer(auth, path, params);
  return 'body' in got ? got.body : null;
}

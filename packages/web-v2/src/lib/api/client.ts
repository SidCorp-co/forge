import { CORE_URL } from '@/lib/utils/core-url';
import { announceSessionEnded, isSessionEndedAnswer } from './session-ended';
import { reportTransportFailure } from './transport-failure';

const API_URL = import.meta.env.VITE_API_URL || '/api';

/** WebSocket URL. Prefer `VITE_WS_URL`; otherwise derive from the API
 *  URL. With the relative default this resolves to `/ws` (same-origin). */
export const WS_URL =
  import.meta.env.VITE_WS_URL || `${CORE_URL.replace(/^http/, 'ws')}/ws`;

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;
  readonly body?: unknown;

  constructor(
    status: number,
    message: string,
    code?: string,
    details?: unknown,
    body?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    if (code !== undefined) this.code = code;
    if (details !== undefined) this.details = details;
    if (body !== undefined) this.body = body;
  }
}

/** Core's refusal envelope `{ error: { code, message, refusals } }`: its details are the message. */
function refusalOf(error: unknown): { message: string; code?: string } | null {
  if (!error || typeof error !== 'object') return null;
  const { code, message, refusals } = error as { code?: unknown; message?: unknown; refusals?: unknown };
  if (typeof message !== 'string') return null;
  const details = Array.isArray(refusals)
    ? refusals.map((r) => (r as { detail?: unknown })?.detail).filter((d): d is string => typeof d === 'string')
    : [];
  return {
    message: details.length > 0 ? details.join('; ') : message,
    ...(typeof code === 'string' ? { code } : {}),
  };
}

/** A refusal, raised as an ApiError; a session-ended one is announced first so the app signs out. */
async function refusalFrom(res: Response): Promise<ApiError> {
  const { message, code, details, body } = await parseErrorBody(res);
  if (isSessionEndedAnswer(res.status, code)) announceSessionEnded();
  return new ApiError(res.status, message, code, details, body);
}

async function parseErrorBody(res: Response): Promise<{
  message: string;
  code?: string;
  details?: unknown;
  body?: unknown;
}> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === 'object') {
      const b = body as { error?: unknown; details?: unknown; message?: unknown; code?: unknown };
      const refused = refusalOf(b.error);
      if (refused) return { ...refused, details: b.details, body };
      const msg = typeof b.message === 'string' ? b.message : res.statusText;
      const code = typeof b.code === 'string' ? b.code : undefined;
      return { message: msg, code, details: b.details, body };
    }
    return { message: res.statusText, body };
  } catch {
  }
  return { message: res.statusText };
}

/**
 * Every request this module makes goes out through here, and it is the ONLY
 * place a rejected `fetch` is reported.
 */
async function sendRequest(endpoint: string, init: RequestInit): Promise<Response> {
  const url = `${API_URL}${endpoint}`;
  try {
    return await fetch(url, init);
  } catch (err) {
    reportTransportFailure(err, { url, method: init.method ?? 'GET' });
    throw err;
  }
}

/** How long a person's act waits before its one retry on a 503. */
const ACT_RETRY_MS = 2000;

const isRead = (method: string | undefined): boolean => !method || method === 'GET' || method === 'HEAD';

async function fetchRaw(endpoint: string, options: RequestInit = {}): Promise<Response> {
  const hasBody = options.body !== undefined && options.body !== null;
  const headers = new Headers(options.headers);
  if (hasBody && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const send = () =>
    sendRequest(endpoint, {
      ...options,
      credentials: 'include',
      headers,
    });
  let res = await send();
  // A person's act (anything but a read) that meets a 503 while core restarts is sent once more
  // after a short wait; a read is retried by its query (ISS-2135).
  if (res.status === 503 && !isRead(options.method)) {
    await new Promise((resolve) => setTimeout(resolve, ACT_RETRY_MS));
    res = await send();
  }

  if (!res.ok) {
    throw await refusalFrom(res);
  }

  return res;
}

/** JSON-returning client. Returns `undefined` on 204 No Content. */
export async function apiClient<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const res = await fetchRaw(endpoint, options);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** A file core serves for download: its bytes, and the name its Content-Disposition gives (null for none). */
interface ApiFile {
  blob: Blob;
  name: string | null;
}

/** File-returning client: the session's cookie, core's refusal envelope on a failure, the bytes as sent. */
export async function apiFile(endpoint: string): Promise<ApiFile> {
  const res = await fetchRaw(endpoint);
  const disposition = res.headers.get('content-disposition') ?? '';
  return { blob: await res.blob(), name: /filename="([^"]+)"/.exec(disposition)?.[1] ?? null };
}

/**
 * Raw-bytes client, for the capability-authenticated upload endpoint: the
 * ticket in the path IS the authorization, so this sends no credentials and no
 * JSON envelope — the body is the file.
 */
export async function apiPutBytes<T>(endpoint: string, file: Blob): Promise<T> {
  const res = await sendRequest(endpoint, {
    method: 'PUT',
    body: file,
    headers: file.type ? { 'Content-Type': file.type } : undefined,
  });
  if (!res.ok) {
    throw await refusalFrom(res);
  }
  return (await res.json()) as T;
}

/** Multipart-aware client. Sends FormData without the JSON Content-Type. */
export async function apiMultipart<T>(endpoint: string, formData: FormData): Promise<T> {
  const res = await sendRequest(endpoint, {
    method: 'POST',
    credentials: 'include',
    body: formData,
  });
  if (!res.ok) {
    throw await refusalFrom(res);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/**
 * List-returning client. Core answers a paginated list with a
 * `{ items, total, hasMore, … }` envelope; routes that do not paginate still
 * answer with a bare array.
 */
export async function apiClientList<T, E = unknown>(
  endpoint: string,
  options: RequestInit = {},
): Promise<{ items: T[]; totalCount: number; extra?: E }> {
  const res = await fetchRaw(endpoint, options);
  if (res.status === 204) return { items: [], totalCount: 0 };

  const body = (await res.json()) as T[] | ({ items: T[]; total: number } & Record<string, unknown>);
  if (!Array.isArray(body)) {
    const { items, total, returned, limit, offset, hasMore, ...rest } = body;
    return {
      items: items ?? [],
      totalCount: total,
      ...(Object.keys(rest).length > 0 ? { extra: rest as E } : {}),
    };
  }

  const items = body ?? [];
  const header = res.headers.get('X-Total-Count');
  if (header === null) {
    throw new Error(
      `${endpoint}: list response states no total — cannot tell a full list from a truncated page`,
    );
  }
  const totalCount = Number(header);
  if (!Number.isFinite(totalCount)) {
    throw new Error(`${endpoint}: X-Total-Count is not a number (${header})`);
  }
  return { items, totalCount };
}

/**
 * Cursor-paged list client: walks every page and answers the whole set.
 *
 * `total` on a cursor envelope counts what the query matched, which for the
 * comment thread is every comment while a page carries only top-level ones —
 * so it is reported as the caller's `totalCount` and is NOT what the walk
 * stops on.
 */
export async function apiClientCursorAll<T>(
  endpoint: string,
  options: RequestInit = {},
): Promise<{ items: T[]; totalCount: number }> {
  const MAX_PAGES = 200;
  const joiner = endpoint.includes("?") ? "&" : "?";
  const items: T[] = [];
  let cursor: string | null = null;
  let totalCount = 0;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = cursor === null ? endpoint : `${endpoint}${joiner}cursor=${encodeURIComponent(cursor)}`;
    const res = await fetchRaw(url, options);
    if (res.status === 204) return { items, totalCount };

    const body: unknown = await res.json();
    if (!isCursorPage<T>(body)) {
      throw new Error(`${endpoint}: answered no cursor envelope — cannot page this list`);
    }
    items.push(...body.items);
    totalCount = body.total;
    cursor = body.nextCursor;
    if (cursor === null) return { items, totalCount };
  }
  throw new Error(`${endpoint}: still returning a cursor after ${MAX_PAGES} pages`);
}

function isCursorPage<T>(
  body: unknown,
): body is { items: T[]; total: number; nextCursor: string | null } {
  if (typeof body !== "object" || body === null) return false;
  const b = body as { items?: unknown; total?: unknown; nextCursor?: unknown };
  return Array.isArray(b.items) && typeof b.total === "number" && "nextCursor" in b;
}

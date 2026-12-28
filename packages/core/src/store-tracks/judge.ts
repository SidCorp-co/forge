// The one judgement of a store track write (ISS-2341) for the master's PUT and the room's store_track.

import type { Refusal } from '@forge/contracts/refusal';
import {
  STORE_TRACK_SHAPE,
  type StoreTrackRefusalCode,
  type StoreTrackWrite,
  storeTrackWriteSchema,
} from '@forge/contracts/store-tracks';
import type { z } from 'zod';
import { jsonPointer } from '../lib/refusal.js';

const CODE_AT: Readonly<Record<string, StoreTrackRefusalCode>> = {
  app: 'STORE_TRACK_APP_MISSING',
  store: 'STORE_TRACK_STORE_UNKNOWN',
  track: 'STORE_TRACK_TRACK_UNKNOWN',
};

function sent(data: unknown, field: string): string {
  const value = typeof data === 'object' && data !== null ? Reflect.get(data, field) : undefined;
  return value === undefined || value === '' ? 'left out' : JSON.stringify(value);
}

export function storeTrackRefusals(issues: readonly z.core.$ZodIssue[], data: unknown): Refusal[] {
  return issues.map((i) => {
    const field = String(i.path[0] ?? '');
    const code = CODE_AT[field] ?? 'BAD_REQUEST';
    const what =
      code === 'BAD_REQUEST' ? i.message : `\`${field}\` is ${sent(data, field)}: ${i.message}`;
    return {
      code,
      path: jsonPointer(i.path),
      detail: `${what}. A store track is ${STORE_TRACK_SHAPE}`,
    };
  });
}

export type Judged = { ok: true; value: StoreTrackWrite } | { ok: false; refusals: Refusal[] };

export function judgeStoreTrack(body: unknown): Judged {
  const parsed = storeTrackWriteSchema.safeParse(body);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, refusals: storeTrackRefusals(parsed.error.issues, body) };
}

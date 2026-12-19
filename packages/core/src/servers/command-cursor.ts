// The `before` of the machine history: an opaque cursor over (created time to the microsecond, id), so a
// page never repeats or skips rows that share an instant (ISS-1960).

import type { Refusal } from '../lib/refusal.js';

const STAMP_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The `before` of a page: the (time, id) of its oldest row, so rows sharing an instant are neither repeated nor skipped. */
export function cursorFor(stamp: string, id: string): string {
  return Buffer.from(`${stamp}|${id}`).toString('base64url');
}

export function cursorOf(raw: string): { stamp: string; id: string } | null {
  const [stamp, id, extra] = Buffer.from(raw, 'base64url').toString().split('|');
  return extra === undefined && stamp && id && STAMP_SHAPE.test(stamp) && UUID_SHAPE.test(id)
    ? { stamp, id }
    : null;
}

/** The refusal for a `before` that is no cursor this door gave out, or null. */
export function commandCursorRefusal(before: string | undefined): Refusal | null {
  if (before === undefined || cursorOf(before)) return null;
  return {
    code: 'SERVER_COMMAND_CURSOR',
    path: '/before',
    detail: 'before is not a cursor: pass the nextCursor of the previous page unchanged',
  };
}

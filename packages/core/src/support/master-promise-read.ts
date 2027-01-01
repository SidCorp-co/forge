// FB-1682: every promise still open on a project, whatever its time; one kept or released is not listed. One whose
// words name an issue or a release and that waits on nothing is marked so (ISS-2288 c135).

import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import {
  chargedTo,
  heldPrefixesOf,
  PROMISE_TOOL,
  stillOpen,
  waitNamed,
  waitsOnNothingSaid,
} from './master-promise.js';

export interface PromiseMove {
  by: string;
  at: string;
  reason: string;
  to?: string;
  waitsOn?: string;
}

export interface OpenPromise {
  id: string;
  rid: string;
  thread: string;
  what: string;
  dueAt: string;
  waitsOn: string | null;
  waitsOnNothing?: string;
  moves: PromiseMove[];
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function moveOf(raw: unknown): PromiseMove {
  const m = (raw ?? {}) as Record<string, unknown>;
  const to = str(m.to);
  const waitsOn = str(m.waitsOn);
  return {
    by: str(m.by) ?? '',
    at: str(m.at) ?? '',
    reason: str(m.reason) ?? '',
    ...(to ? { to } : {}),
    ...(waitsOn ? { waitsOn } : {}),
  };
}

export async function openPromisesOf(projectId: string): Promise<OpenPromise[]> {
  const rows = await db
    .select({
      id: supportActions.id,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      input: supportActions.input,
      output: supportActions.output,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(and(chargedTo(projectId), eq(supportActions.tool, PROMISE_TOOL), stillOpen()))
    .orderBy(asc(sql`${supportActions.input}->>'dueAt'`));
  const held = await heldPrefixesOf(projectId);
  return rows.map((r) => {
    const input = (r.input ?? {}) as Record<string, unknown>;
    const moves = (r.output as { moves?: unknown } | null)?.moves;
    const named = str(input.waitsOn) ? null : waitNamed(str(input.what) ?? '', held);
    return {
      id: r.id,
      rid: r.rid,
      thread: r.thread ?? '',
      what: str(input.what) ?? '',
      dueAt: str(input.dueAt) ?? '',
      waitsOn: str(input.waitsOn) ?? null,
      ...(named ? { waitsOnNothing: waitsOnNothingSaid(projectId, r.id, named) } : {}),
      moves: Array.isArray(moves) ? moves.map(moveOf) : [],
    };
  });
}

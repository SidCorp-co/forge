// FB-1682: every promise still open on a project, whatever its time; one kept or released is not listed.

import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import {
  chargedTo,
  heldPrefixesOf,
  issueKeyNamed,
  PROMISE_TOOL,
  stillOpen,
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
  /** ISS-2288 c135: set where its words name an issue of the project and it waits on nothing. */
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
    const key = str(input.waitsOn) ? null : issueKeyNamed(str(input.what) ?? '', held);
    return {
      id: r.id,
      rid: r.rid,
      thread: r.thread ?? '',
      what: str(input.what) ?? '',
      dueAt: str(input.dueAt) ?? '',
      waitsOn: str(input.waitsOn) ?? null,
      ...(key ? { waitsOnNothing: waitsOnNothingSaid(projectId, r.id, key) } : {}),
      moves: Array.isArray(moves) ? moves.map(moveOf) : [],
    };
  });
}

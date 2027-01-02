// FB-1682: every promise still open on a project, whatever its time; one kept or released is not listed.
// ISS-2288 c26: one promise, wherever it went and however it closed, read by any project it was charged to.

import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { orgSiblingProjects } from '../projects/index.js';
import {
  chargedTo,
  heldPrefixesOf,
  PROMISE_TOOL,
  promiseOwnerOf,
  stillOpen,
  waitNamed,
  waitsOnNothingSaid,
} from './master-promise.js';
import { no, type Outcome } from './outcome.js';

export interface PromiseMove {
  by: string;
  at: string;
  reason: string;
  from?: string;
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
  const from = str(m.from);
  const to = str(m.to);
  const waitsOn = str(m.waitsOn);
  return {
    by: str(m.by) ?? '',
    at: str(m.at) ?? '',
    reason: str(m.reason) ?? '',
    ...(from ? { from } : {}),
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

interface ProjectRef {
  id: string;
  slug: string;
}

export interface PromiseRecord {
  id: string;
  rid: string;
  thread: string;
  what: string;
  dueAt: string;
  waitsOn: string | null;
  /** The project whose room record holds it. */
  recordedOn: ProjectRef;
  chargedTo: ProjectRef;
  state: 'open' | 'kept' | 'released';
  /** The delivered post that named it in `closes`. */
  kept?: { post: string; at: string };
  released?: PromiseMove;
  moves: PromiseMove[];
}

/**
 * One promise as any project it was ever charged to reads it: where it sits now, whether it is open, kept
 * or released, and each move. A project it never touched is answered as for an unknown id.
 */
export async function promiseRecordOf(
  projectId: string,
  promiseId: string,
): Promise<Outcome<PromiseRecord>> {
  const [row] = await db
    .select({
      id: supportActions.id,
      projectId: supportActions.projectId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      input: supportActions.input,
      output: supportActions.output,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(and(eq(supportActions.id, promiseId), eq(supportActions.tool, PROMISE_TOOL)))
    .limit(1);
  const output = (row?.output ?? {}) as { moves?: unknown; released?: unknown };
  const moves = Array.isArray(output.moves) ? output.moves.map(moveOf) : [];
  const released = output.released ? moveOf(output.released) : undefined;
  const owner = row ? promiseOwnerOf(row) : '';
  const touched = new Set([
    row?.projectId,
    owner,
    ...[...moves, ...(released ? [released] : [])].flatMap((m) => [m.from, m.to]),
  ]);
  if (!row || !touched.has(projectId)) {
    return no(
      'SUPPORT_PROMISE_UNKNOWN',
      '/promise',
      `${promiseId} is no promise your project was ever charged with: name the id your owed line or the open list gives.`,
    );
  }
  const [post] = await db
    .select({ id: supportActions.id, at: supportActions.createdAt })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.tool, 'master_post'),
        isNotNull(supportActions.externalId),
        sql`${supportActions.input}->>'closes' = ${promiseId}`,
      ),
    )
    .limit(1);
  const slugs = new Map((await orgSiblingProjects(projectId)).map((p) => [p.id, p.slug]));
  const ref = (id: string): ProjectRef => ({ id, slug: slugs.get(id) ?? id });
  const input = (row.input ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    value: {
      id: row.id,
      rid: row.rid,
      thread: row.thread ?? '',
      what: str(input.what) ?? '',
      dueAt: str(input.dueAt) ?? '',
      waitsOn: str(input.waitsOn) ?? null,
      recordedOn: ref(row.projectId),
      chargedTo: ref(owner),
      state: post ? 'kept' : released ? 'released' : 'open',
      ...(post ? { kept: { post: post.id, at: post.at.toISOString() } } : {}),
      ...(released ? { released } : {}),
      moves,
    },
  };
}

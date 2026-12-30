// A waiting message is owed only to a project the post door would take it from (ISS-2288).

import { type PlacedPoint, placedProjectsFrom, placedProjectsOf } from './placed-owner.js';
import { masterReach, type Postable, postsIn } from './post-reach.js';
import { heldRoomsOfProject, roomIsBound } from './rooms.js';
import { roomsOnRid } from './store.js';
import { answersOfRow } from './thread-answer.js';

interface ReachRow {
  id: string;
  conversationId?: string | null;
  externalId?: string | null;
  rid: string;
  thread: string;
  actorKind: string;
  projects: unknown;
}

export async function boundRidsOf(projectId: string): Promise<string[]> {
  const rooms = await heldRoomsOfProject(projectId);
  const bound = await Promise.all(rooms.map((room) => roomIsBound(room)));
  return [...new Set(rooms.filter((_, i) => bound[i]).map((room) => room.rid))];
}

function memo<T>(read: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const held = new Map<string, Promise<T>>();
  return (key) => {
    let found = held.get(key);
    if (!found) {
      found = read(key);
      held.set(key, found);
    }
    return found;
  };
}

export async function owedByReach(
  rows: ReachRow[],
  forProject: string,
  ownThreads: readonly { rid: string; thread: string }[],
  points?: ReadonlyMap<string, readonly PlacedPoint[]>,
): Promise<Map<string, string>> {
  const persons = rows.filter((r) => r.actorKind !== 'core');
  const placed = points
    ? placedProjectsFrom(
        persons.map((r) => ({
          id: r.id,
          conversationId: r.conversationId ?? null,
          externalId: r.externalId ?? null,
        })),
        points,
      )
    : await placedProjectsOf(persons);
  const reachOf = memo<Postable[]>(async (id) => (await masterReach(id, undefined)).rooms);
  const canPost = async (id: string, rid: string) => postsIn(id, rid, await reachOf(id));
  const anyCanPost = async (ids: readonly string[], rid: string) => {
    for (const id of ids) if (await canPost(id, rid)) return true;
    return false;
  };
  const namedBy = memo<string[]>(async (rid) => {
    const out = new Set<string>();
    for (const room of await roomsOnRid(rid)) {
      if (await roomIsBound(room)) out.add(room.projectId);
    }
    return [...out];
  });
  const undeliverable = new Map<string, string>();
  const kept: ReachRow[] = [];
  for (const r of rows) {
    if (r.actorKind === 'core') {
      kept.push(r);
      continue;
    }
    const on = placed.get(r.id) ?? answersOfRow(r.projects);
    const own = ownThreads.some((t) => t.rid === r.rid && t.thread === r.thread);
    if (on.includes(forProject) || own) {
      if (await canPost(forProject, r.rid)) {
        kept.push(r);
      } else if (!(await anyCanPost(on, r.rid)) && (await namedBy(r.rid)).length === 0) {
        undeliverable.set(r.id, `no active binding names room ${r.rid}`);
        kept.push(r);
      } else continue;
      r.projects = on;
    } else if ((await namedBy(r.rid)).includes(forProject) && !(await anyCanPost(on, r.rid))) {
      r.projects = [forProject];
      kept.push(r);
    }
  }
  rows.splice(0, rows.length, ...kept);
  return undeliverable;
}

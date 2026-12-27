// Who a waiting room message is owed to (ISS-2288 c106): only a project that can post in its room
// now, by the post door's own rule (`post-reach.ts`). A room taken out of a project's binding hands
// its waiting messages to the project whose binding names it; where none does, the message stays
// listed as undeliverable, naming the room.

import { placedProjectsOf } from './placed-owner.js';
import { masterReach, type Postable, postsIn } from './post-reach.js';
import { heldRoomsOfProject, roomIsBound } from './rooms.js';
import { roomsOnRid } from './store.js';
import { answersOfRow } from './thread-answer.js';

interface ReachRow {
  id: string;
  rid: string;
  thread: string;
  actorKind: string;
  projects: unknown;
}

/** The chat rooms an active binding of `projectId` names: what it takes over from a binding that let one go. */
export async function boundRidsOf(projectId: string): Promise<string[]> {
  const rids = new Set<string>();
  for (const room of await heldRoomsOfProject(projectId)) {
    if (await roomIsBound(room)) rids.add(room.rid);
  }
  return [...rids];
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

/**
 * Keeps in `rows` what `forProject` is owed, each row's projects set to those it is owed by: where
 * the receiver placed it, else where it was voiced. Returns why each undeliverable row is one.
 */
export async function owedByReach(
  rows: ReachRow[],
  forProject: string,
  ownThreads: readonly { rid: string; thread: string }[],
): Promise<Map<string, string>> {
  const placed = await placedProjectsOf(rows.filter((r) => r.actorKind !== 'core'));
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
    // a fact core recorded is answered through the record as well as by a post: it stays with its projects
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

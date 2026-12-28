// What a voiced master is handed with each room message it is woken for (ISS-1885, REQ-128, owner 2026-12-18:
// "does a master gather enough context before it replies?"). The context door is a pull and a master may
// skip it; this is the push: the thread's turns since the master's last post (never fewer than
// PUSHED_FLOOR), the open records the thread is linked to with their files and when each was attached, and the
// decisions recorded for those records. It reuses the door's own reads (`threadPosts`, `linkedTo`,
// `decisionsOfTarget`), refuses nothing and gates no post: the master writes after reading what it was handed.

import { targetOf } from './carry-files.js';
import { clip, linkedTo } from './master-context-thread.js';
import { type ThreadPost, TREE_DOOR, threadPosts } from './master-thread-read.js';
import { type PushedTree, pushedTreeOf } from './pushed-tree.js';
import { decisionsOfTarget, type RoomDecision } from './room-decisions.js';
import { roomsOnRid } from './store.js';

/** Turns pushed at least, even where the master posted later than all of them. */
export const PUSHED_FLOOR = 8;
/** Turns read to find the master's last post. */
const PUSHED_WINDOW = 40;
const TURN_CLIP = 600;

export interface PushedContext {
  posts: {
    by: string;
    name?: string;
    project?: string;
    at: string;
    text: string;
    tree?: NonNullable<ThreadPost['tree']>;
    claimedBy?: string;
    message?: string;
    images?: { name: string; mime: string; ref: string }[];
    imagesOmitted?: number;
  }[];
  linked: {
    key: string;
    title: string;
    kind: 'feedback' | 'issue';
    status: string | null;
    files: { id: string; name: string; attachedAt: string }[];
  }[];
  decisions: { item: string; key: string; value: string; by: string; at: string }[];
  treeDoor?: string;
  tree?: PushedTree;
}

/** The thread's turns since the master's last post, floored at `PUSHED_FLOOR`, oldest first. */
export function turnsPushed(posts: readonly ThreadPost[]): ThreadPost[] {
  let lastMaster = -1;
  posts.forEach((p, i) => {
    if (p.by === 'master') lastMaster = i;
  });
  const from = Math.min(lastMaster + 1, Math.max(0, posts.length - PUSHED_FLOOR));
  return posts.slice(from);
}

async function decisionsOfItem(
  projectId: string,
  item: string,
): Promise<PushedContext['decisions']> {
  const target = await targetOf(projectId, item);
  if (!target.ok) return [];
  return (await decisionsOfTarget(target.value))
    .filter((x: RoomDecision) => x.current)
    .map((d) => ({ item, key: d.key, value: d.value, by: d.by, at: d.at }));
}

export async function pushedContextOf(
  projectId: string,
  rid: string,
  thread: string,
): Promise<PushedContext> {
  const holders = await roomsOnRid(rid);
  const room = holders.find((r) => r.projectId === projectId) ?? holders[0];
  if (!room) return { posts: [], linked: [], decisions: [] };
  const linkedRead = linkedTo(projectId, holders, thread);
  linkedRead.catch(() => undefined);
  const posts = turnsPushed(await threadPosts(room, thread, PUSHED_WINDOW));
  // the tree, the linked records and their decisions side by side: none waits on another (ISS-2304)
  const [tree, linked, decided] = await Promise.all([
    pushedTreeOf(posts),
    linkedRead,
    linkedRead.then((items) =>
      Promise.all(items.map((item) => decisionsOfItem(projectId, item.key))),
    ),
  ]);
  const decisions: PushedContext['decisions'] = decided.flat();
  return {
    ...(posts.some((p) => p.tree) ? { treeDoor: TREE_DOOR } : {}),
    ...(tree ? { tree } : {}),
    posts: posts.map((p) => ({
      by: p.by,
      ...(p.name ? { name: p.name } : {}),
      ...(p.project ? { project: p.project } : {}),
      at: p.at,
      text: clip(p.text, TURN_CLIP),
      ...(p.tree ? { tree: p.tree } : {}),
      ...(p.claimedBy ? { claimedBy: p.claimedBy } : {}),
      ...(p.images?.length && p.message ? { message: p.message, images: p.images } : {}),
      ...(p.imagesOmitted ? { imagesOmitted: p.imagesOmitted } : {}),
    })),
    linked: linked.map((l) => ({
      key: l.key,
      title: l.title,
      kind: l.kind,
      status: l.status,
      files: l.files.map((f) => ({ id: f.id, name: f.name, attachedAt: f.attachedAt })),
    })),
    decisions,
  };
}

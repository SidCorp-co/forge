// What a voiced master is handed with each room message it is woken for (ISS-1885, REQ-128, owner 2026-12-18:
// "does a master gather enough context before it replies?"). The context door is a pull and a master may
// skip it; this is the push: the thread's turns since the master's last post (never fewer than
// PUSHED_FLOOR), the open records the thread is linked to with their files and when each was attached, and the
// decisions recorded for those records, each read once for every heard thread; it refuses nothing and gates no post.

import { feedbackKey } from '@forge/contracts/feedback';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { feedback } from '../db/schema-feedback.js';
import type { Target } from './carry-files.js';
import { type LinkedRecord, linkedToEach } from './master-context-linked.js';
import { clip } from './master-context-thread.js';
import { type ThreadPost, TREE_DOOR, threadPostsEach } from './master-thread-read.js';
import { type PushedTree, pushedTreesOf } from './pushed-tree.js';
import { decisionsOfTargets, type RoomDecision } from './room-decisions.js';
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
    files?: { n: number; name: string; mime: string; size?: number }[];
    filesOmitted?: number;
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

// as `carry-files.ts:targetOf` resolves a key here: a sibling's feedback by its number in this project
async function targetsOfItems(
  projectId: string,
  items: readonly LinkedRecord[],
): Promise<Map<string, Target>> {
  const out = new Map<string, Target>();
  for (const item of items) {
    if (item.own) out.set(item.key, { kind: item.kind, id: item.id, key: item.key });
  }
  const seqs = [
    ...new Set(
      items
        .filter((i) => i.kind === 'feedback' && !i.own)
        .map((i) => Number(i.key.replace(/\D+/g, ''))),
    ),
  ];
  if (seqs.length === 0) return out;
  const fbRows = await db
    .select({ id: feedback.id, seq: feedback.fbSeq })
    .from(feedback)
    .where(and(eq(feedback.projectId, projectId), inArray(feedback.fbSeq, seqs)));
  for (const item of items) {
    if (item.own || item.kind !== 'feedback') continue;
    const row = fbRows.find((r) => feedbackKey(r.seq) === item.key);
    if (row) out.set(item.key, { kind: 'feedback', id: row.id, key: item.key });
  }
  return out;
}

export async function pushedContextOf(
  projectId: string,
  rid: string,
  thread: string,
): Promise<PushedContext> {
  const pushed = (await pushedContextsOf(projectId, [{ rid, thread }])).get(pushedAt(rid, thread));
  if (!pushed) throw new Error(`the pushed context of thread ${thread} in ${rid} was not read`);
  return pushed;
}

export const pushedAt = (rid: string, thread: string) => `${rid}\u0000${thread}`;

export async function pushedContextsOf(
  projectId: string,
  at: readonly { rid: string; thread: string }[],
): Promise<Map<string, PushedContext>> {
  const out = new Map<string, PushedContext>();
  const byRid = new Map<string, string[]>();
  for (const a of at) byRid.set(a.rid, [...new Set([...(byRid.get(a.rid) ?? []), a.thread])]);
  await Promise.all(
    [...byRid].map(async ([rid, threads]) => {
      const holders = await roomsOnRid(rid);
      const room = holders.find((r) => r.projectId === projectId) ?? holders[0];
      if (!room) {
        for (const t of threads)
          out.set(pushedAt(rid, t), { posts: [], linked: [], decisions: [] });
        return;
      }
      const linkedRead = linkedToEach(projectId, holders, threads);
      linkedRead.catch(() => undefined);
      const postsOf = await threadPostsEach(room, threads, PUSHED_WINDOW);
      const pushedOf = new Map(threads.map((t) => [t, turnsPushed(postsOf.get(t) ?? [])]));
      const [trees, linkedOf] = await Promise.all([
        pushedTreesOf(threads.map((t) => pushedOf.get(t) ?? [])),
        linkedRead,
      ]);
      const items = [...linkedOf.values()].flat();
      const targets = await targetsOfItems(projectId, items);
      const decided = await decisionsOfTargets([
        ...new Map([...targets.values()].map((t) => [t.id, t])).values(),
      ]);
      threads.forEach((thread, i) => {
        const posts = pushedOf.get(thread) ?? [];
        const tree = trees[i];
        const linked = linkedOf.get(thread) ?? [];
        const decisions: PushedContext['decisions'] = linked.flatMap((item) => {
          const target = targets.get(item.key);
          if (!target) return [];
          return (decided.get(target.id) ?? [])
            .filter((x: RoomDecision) => x.current)
            .map((d) => ({ item: item.key, key: d.key, value: d.value, by: d.by, at: d.at }));
        });
        out.set(pushedAt(rid, thread), {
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
            ...(p.message && (p.images?.length || p.files?.length) ? { message: p.message } : {}),
            ...(p.images?.length && p.message ? { images: p.images } : {}),
            ...(p.imagesOmitted ? { imagesOmitted: p.imagesOmitted } : {}),
            ...(p.files?.length
              ? {
                  files: p.files.map(({ n, name, mime, size }) => ({
                    n,
                    name,
                    mime,
                    ...(size ? { size } : {}),
                  })),
                }
              : {}),
            ...(p.filesOmitted ? { filesOmitted: p.filesOmitted } : {}),
          })),
          linked: linked.map((l) => ({
            key: l.key,
            title: l.title,
            kind: l.kind,
            status: l.status,
            files: l.files.map((f) => ({ id: f.id, name: f.name, attachedAt: f.attachedAt })),
          })),
          decisions,
        });
      });
    }),
  );
  return out;
}

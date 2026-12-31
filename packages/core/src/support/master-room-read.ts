// A master reads its own bound room by its rid as `:thread` (FB-1857), newest-moved threads first; another
// project's shared operations room is never listed, its threads read one at a time, the project's own alone.

import { and, desc, inArray, lt, max, ne, notLike, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { type MasterThreadRead, type ThreadPost, threadWindows } from './master-thread-read.js';
import { no, type Outcome } from './outcome.js';
import { isShared, masterReach, type Postable } from './post-reach.js';
import { CHECK_THREAD_PREFIX, QUESTION_THREAD_PREFIX, RELEASE_THREAD_PREFIX } from './rules.js';
import { roomsOnRid } from './store.js';
import { TOP_LEVEL } from './thread.js';

export interface RoomThread {
  thread: string;
  posts: number;
  lastAt: string;
  last?: ThreadPost;
  read: string;
}

export type MasterRoomRead = MasterThreadRead & { threads: RoomThread[] };

const KINDS = ['message_in', 'reply', 'routed', 'announced'] as const;
const CORE_PREFIXES = [CHECK_THREAD_PREFIX, RELEASE_THREAD_PREFIX, QUESTION_THREAD_PREFIX];

async function recentThreads(at: Postable, n: number, before: Date | undefined) {
  const holders = await roomsOnRid(at.room.rid);
  const rooms = holders.some((r) => r.id === at.room.id) ? holders : [at.room, ...holders];
  const lastAt = max(supportActions.createdAt);
  const rows = await db
    .select({
      thread: supportActions.thread,
      lastAt,
      posts: sql<number>`count(DISTINCT ${supportActions.externalId})::int`,
    })
    .from(supportActions)
    .where(
      and(
        inArray(
          supportActions.roomId,
          rooms.map((r) => r.id),
        ),
        inArray(supportActions.kind, KINDS),
        ne(supportActions.thread, TOP_LEVEL),
        ...CORE_PREFIXES.map((p) => notLike(supportActions.thread, `${p}%`)),
      ),
    )
    .groupBy(supportActions.thread)
    .having(before ? lt(lastAt, before) : undefined)
    .orderBy(desc(lastAt))
    .limit(n + 1);
  return rows.flatMap((r) =>
    r.thread && r.lastAt ? [{ thread: r.thread, lastAt: r.lastAt, posts: Number(r.posts) }] : [],
  );
}

export async function readRoomAsMaster(
  actor: { userId: string; projectId: string },
  input: {
    thread: string;
    rid?: string | undefined;
    n: number;
    before?: Date | undefined;
    message?: string | undefined;
  },
): Promise<Outcome<MasterRoomRead> | null> {
  if (input.rid && input.rid !== input.thread) return null;
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  const { rooms, followed } = await masterReach(actor.projectId, input.thread);
  const at = rooms.find(
    (r) => r.room.rid === input.thread && !(followed.includes(r) && isShared(r.room)),
  );
  if (!at) return null;
  const door = `GET /api/projects/${actor.projectId}/support/master-posts/threads`;
  if (input.message) {
    return no(
      'SUPPORT_MESSAGE_UNKNOWN',
      '/message',
      `${input.thread} is room ${at.room.rid} itself, read as its recent threads, which take no \`message\`: read the thread a message is in with ${door}/<thread>?rid=${at.room.rid}&message=${input.message}. Nothing was read.`,
    );
  }
  const found = await recentThreads(at, input.n, input.before);
  const listed = found.slice(0, input.n);
  const asked = listed.map((t) => t.thread);
  const [firsts, lasts] = await Promise.all([
    threadWindows(at.room, asked, { shown: 1, from: new Date(0) }),
    threadWindows(at.room, asked, { shown: 1 }),
  ]);
  const threads = listed.map((t): RoomThread => {
    const opened = firsts.get(t.thread)?.posts[0];
    const last = lasts.get(t.thread)?.posts[0];
    return {
      thread: t.thread,
      posts: t.posts,
      lastAt: t.lastAt.toISOString(),
      ...(last && t.posts > 1 && last.message !== opened?.message ? { last } : {}),
      read: `${door}/${t.thread}?rid=${at.room.rid}`,
    };
  });
  const posts = listed
    .flatMap((t) => firsts.get(t.thread)?.posts.slice(0, 1) ?? [])
    .sort((a, b) => a.at.localeCompare(b.at));
  const oldest = listed.at(-1);
  return {
    ok: true,
    value: {
      rid: at.room.rid,
      thread: input.thread,
      readers: at.team ? 'team' : 'users',
      posts,
      threads,
      ...(found.length > listed.length && oldest
        ? {
            earlier: `older threads were left out: ${door}/${at.room.rid}?rid=${at.room.rid}&before=${encodeURIComponent(oldest.lastAt.toISOString())}&n=${input.n}`,
          }
        : {}),
    },
  };
}

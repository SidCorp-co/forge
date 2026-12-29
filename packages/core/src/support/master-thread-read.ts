// A master reads a users' thread before it posts there (ISS-1406, owner 2026-11-22: "check first;
// answer only the right matter at the right time"). In Forge-Feedback a master posted ten seconds
// after the room agent and contradicted it, and two more masters posted on matters the thread was
// not about: none of them could see what the thread had just been told. This door shows the
// thread's recent posts (who, when, what) in any room the master's post reaches (`masterReach`),
// across every binding's record of the group, each text screened as a master's post is.

import { masterLedgerThreadSchema } from '@forge/contracts/support-channel';
import { and, desc, inArray, lte, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { forgeReads } from '../integrations/index.js';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { actorFor, projectResource, requireCan, requiresOnParam } from '../permissions/index.js';
import { checkNoticeRead } from './check-notice-read.js';
import { filesOfInput } from './files.js';
import { type ImageRead, imagesOfInput, type RecordedImage, readImage } from './images.js';
import { roomOfThread, roomRecording, roomRefusal, TOOL } from './master-post.js';
import { scrubUnlessVoiced } from './master-voice.js';
import { type Answerer, answererIn } from './one-answerer.js';
import type { Outcome } from './outcome.js';
import { placedProjectsOf } from './placed-owner.js';
import { isShared, masterReach } from './post-reach.js';
import { isCheckThread } from './rules.js';
import { sharedReach } from './shared-thread.js';
import { type RoomRow, roomsOnRid } from './store.js';
import { type TreeFact, treeFactsOf } from './tree-facts.js';

/** How many of the thread's newest posts are shown. */
const POSTS_SHOWN = 20;
/** How many of the thread's records are read to find them: each member line is one per binding. */
const RECORDS_READ = 120;

/** What a retired line core once posted in a support thread said, by the tool its record names; core posts none now (ISS-2111 c16). */
const CORE_LINES: Readonly<Record<string, string>> = {
  offline: "[core's retired notice: the assistant was offline and the message was kept]",
  turn_failed: "[core's retired notice: the assistant hit a problem and the message was kept]",
};

/** One post of the thread as a master reads it. */
export interface ThreadPost {
  /** `member`, the room `agent`, a project's `master`, or `core`'s own line. */
  by: 'member' | 'agent' | 'master' | 'core';
  /** The member's name, as the chat server gave it. */
  name?: string;
  /** The project whose agent or master posted it, by slug. */
  project?: string;
  at: string;
  text: string;
  tree?: TreeFact;
  claimedBy?: string;
  message?: string;
  images?: RecordedImage[];
  imagesOmitted?: number;
  files?: { name: string; mime: string; size?: number }[];
  /** The pictures a master's post carried, by the name the room sees (ISS-2318). */
  attached?: string[];
}

export interface MasterThreadRead {
  rid: string;
  thread: string;
  /** Who reads the room: its `users`, or the `team`. */
  readers: 'users' | 'team';
  /** Oldest first; a bot post a later one replaced in place shows as the one that stands. */
  posts: ThreadPost[];
  treeDoor?: string;
}

export const TREE_DOOR =
  'a member post with `tree` is placed with POST /api/conversations/<tree.conversation>/tree/place naming tree.message (guide channel-tree); placed: false means the tree holds no placement of it yet';

type Row = {
  id: string;
  roomProject: string;
  placedOn?: string[] | undefined;
  kind: string;
  tool: string | null;
  actorKind: string;
  label: string | null;
  input: unknown;
  output: unknown;
  externalId: string | null;
  conversationId: string | null;
  at: Date;
};

const field = (v: unknown, key: string): unknown =>
  v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined;
const textOf = (v: unknown): string | null => {
  const t = field(v, 'text');
  return typeof t === 'string' ? t : null;
};

function claimOf(row: Row): Answerer | null {
  const stored = answererIn(row.output);
  const [first, ...rest] = row.placedOn ?? [];
  if (!first) return stored;
  return {
    by: stored?.by ?? 'master',
    project: first,
    ...(rest.length ? { projects: [first, ...rest] } : {}),
  };
}

/** The names of the pictures a master's post recorded as posted with it. */
function attachedOf(input: unknown): string[] {
  const raw = field(input, 'attachments');
  if (!Array.isArray(raw)) return [];
  return raw.map((a) => {
    const name = (a as { name?: unknown } | null)?.name;
    return typeof name === 'string' ? name : 'picture';
  });
}

/** What one record says was posted in the thread, or null where it posted nothing there. */
type RawPost = Omit<ThreadPost, 'project' | 'tree'> & {
  projectId?: string;
  claim?: Answerer;
  treeAt?: { conversation: string; external: string };
};

function postOf(row: Row): RawPost | null {
  const at = row.at.toISOString();
  if (row.kind === 'message_in' && row.actorKind === 'member') {
    const text = textOf(row.input);
    const images = imagesOfInput(row.input);
    const files = filesOfInput(row.input);
    const claim = claimOf(row);
    const omitted = (row.input as { imagesOmitted?: unknown } | null)?.imagesOmitted;
    return text === null
      ? null
      : {
          by: 'member',
          name: row.label ?? 'member',
          at,
          text,
          ...(row.conversationId && row.externalId
            ? { treeAt: { conversation: row.conversationId, external: row.externalId } }
            : {}),
          ...(claim ? { claim } : {}),
          ...(row.externalId ? { message: row.externalId } : {}),
          ...(images.length && row.externalId ? { images } : {}),
          ...(files.length
            ? {
                files: files.map(({ name, mime, size }) => ({
                  name,
                  mime,
                  ...(size ? { size } : {}),
                })),
              }
            : {}),
          ...(typeof omitted === 'number' && omitted > 0 ? { imagesOmitted: omitted } : {}),
        };
  }
  if (row.kind === 'reply' && row.actorKind === 'session') {
    const text = textOf(row.input);
    return text === null ? null : { by: 'agent', projectId: row.roomProject, at, text };
  }
  if ((row.kind === 'routed' || row.kind === 'announced') && row.tool === TOOL) {
    const text = textOf(row.input);
    const forId = field(row.input, 'for');
    const projectId = typeof forId === 'string' ? forId : row.roomProject;
    const attached = attachedOf(row.input);
    return text === null
      ? null
      : {
          by: 'master',
          projectId,
          at,
          text,
          ...(row.externalId ? { message: row.externalId } : {}),
          ...(attached.length > 0 ? { attached } : {}),
        };
  }
  // the cap's line names its account, so its record keeps the text it posted (ISS-1601)
  const kept = field(row.output, 'line');
  const line =
    row.tool === 'limit'
      ? typeof kept === 'string'
        ? kept
        : undefined
      : row.tool
        ? CORE_LINES[row.tool]
        : undefined;
  if (row.kind === 'refused' && row.actorKind === 'core' && line) {
    return field(row.output, 'posted') === true ? { by: 'core', at, text: line } : null;
  }
  return null;
}

/** The thread's newest posts on every binding's record of the group, oldest first. */
export async function threadPosts(
  room: RoomRow,
  thread: string,
  shown: number = POSTS_SHOWN,
): Promise<ThreadPost[]> {
  return (await threadPostsEach(room, [thread], shown)).get(thread) ?? [];
}

export async function threadPostsEach(
  room: RoomRow,
  threads: readonly string[],
  shown: number = POSTS_SHOWN,
): Promise<Map<string, ThreadPost[]>> {
  const asked = [...new Set(threads)];
  if (asked.length === 0) return new Map();
  const holders = await roomsOnRid(room.rid);
  const rooms = holders.some((r) => r.id === room.id) ? holders : [room, ...holders];
  const projectOf = new Map(rooms.map((r) => [r.id, r.projectId]));
  const ranked = db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      kind: supportActions.kind,
      tool: supportActions.tool,
      actorKind: supportActions.actorKind,
      label: supportActions.actorLabel,
      input: supportActions.input,
      output: supportActions.output,
      externalId: supportActions.externalId,
      conversationId: supportActions.conversationId,
      at: supportActions.createdAt,
      rank: sql<number>`row_number() OVER (PARTITION BY ${supportActions.thread} ORDER BY ${supportActions.createdAt} DESC)`.as(
        'rank',
      ),
    })
    .from(supportActions)
    .where(
      and(
        inArray(
          supportActions.roomId,
          rooms.map((r) => r.id),
        ),
        inArray(supportActions.thread, asked),
        inArray(supportActions.kind, ['message_in', 'reply', 'routed', 'announced', 'refused']),
      ),
    )
    .as('ranked');
  const all = await db
    .select()
    .from(ranked)
    .where(lte(ranked.rank, RECORDS_READ))
    .orderBy(desc(ranked.at));
  const placed = await placedProjectsOf(
    all.filter((r) => r.kind === 'message_in' && r.actorKind === 'member'),
  );
  // oldest first; a post with a message id already shown is the same message: a member line each
  // binding recorded, or a bot post a later one replaced in place (`one-voice.ts`)
  const newestOf = new Map<string, RawPost[]>();
  for (const thread of asked) {
    const records = all.filter((r) => r.thread === thread);
    const byMessage = new Map<string, number>();
    const posts: RawPost[] = [];
    for (const r of records.reverse()) {
      const post = postOf({
        ...r,
        roomProject: projectOf.get(r.roomId) ?? room.projectId,
        ...(placed.get(r.id) ? { placedOn: placed.get(r.id) } : {}),
      });
      if (!post) continue;
      const held = r.externalId ? byMessage.get(r.externalId) : undefined;
      if (held !== undefined) {
        if (post.by !== 'member') posts[held] = { ...post, at: posts[held]?.at ?? post.at };
        continue;
      }
      if (r.externalId) byMessage.set(r.externalId, posts.length);
      posts.push(post);
    }
    newestOf.set(thread, posts.slice(-shown));
  }
  const newest = [...newestOf.values()].flat();
  const ids = [
    ...new Set(
      newest.flatMap((p) =>
        [p.projectId, p.claim?.project, ...(p.claim?.projects ?? [])].filter(
          (id) => id !== undefined,
        ),
      ),
    ),
  ];
  const [projects, treeOf] = await Promise.all([
    ids.length ? forgeReads().projectsByIds(ids) : [],
    treeFactsOf(newest.flatMap((p) => (p.treeAt ? [p.treeAt] : []))),
  ]);
  const slugOf = (id: string) => projects.find((p) => p.id === id)?.slug ?? id;
  const out = new Map<string, ThreadPost[]>();
  for (const [thread, own] of newestOf) {
    out.set(
      thread,
      await Promise.all(
        own.map(async ({ projectId, treeAt, claim, ...p }) => {
          const tree = treeAt ? treeOf.get(`${treeAt.conversation}|${treeAt.external}`) : undefined;
          return {
            ...p,
            ...(tree ? { tree } : {}),
            ...(claim
              ? {
                  claimedBy: `${(claim.projects ?? [claim.project]).map(slugOf).join(' and ')}${claim.by === 'session' ? "'s room agent" : ''}`,
                }
              : {}),
            ...(projectId ? { project: slugOf(projectId) } : {}),
            text: await scrubUnlessVoiced(room, p.text),
          };
        }),
      ),
    );
  }
  return out;
}

/**
 * A users' or team thread's recent posts, read by the project's master before it posts there: in
 * any room its post reaches, its project's own thread of a shared operations room, never another
 * project's thread there; refused by name where the post would be.
 */
export async function readThreadAsMaster(
  actor: { userId: string; projectId: string },
  input: { thread: string; rid?: string | undefined },
): Promise<Outcome<MasterThreadRead>> {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  const { rooms, followed } = await masterReach(actor.projectId, input.rid);
  const nothing = 'Nothing was read.';
  if (input.rid && !rooms.some((r) => r.room.rid === input.rid)) {
    return roomRefusal(actor.projectId, input.rid, rooms, nothing);
  }
  if (isCheckThread(input.thread)) {
    const notice = await checkNoticeRead(actor.projectId, rooms, input.rid, input.thread);
    if (notice && !notice.ok) return notice;
    if (notice) {
      const { at: held, lines } = notice.value;
      return {
        ok: true,
        value: {
          rid: held.room.rid,
          thread: input.thread,
          readers: held.team ? 'team' : 'users',
          posts: lines,
        },
      };
    }
  }
  const recording = await roomRecording(actor.projectId, rooms, input.rid, input.thread);
  let at = recording;
  if (!at) {
    // another project's shared operations room shows this project's own thread alone (ISS-1242)
    const reach = await sharedReach(actor.projectId, followed, input.rid, input.thread, nothing);
    if (reach && !reach.ok) return reach;
    const open = rooms.filter((r) => !(followed.includes(r) && isShared(r.room)));
    if (reach?.ok) at = reach.value;
    else {
      const found = await roomOfThread(open, input.rid, input.thread, nothing);
      if (!found.ok) return found;
      at = found.value.at;
    }
  }
  return {
    ok: true,
    value: {
      rid: at.room.rid,
      thread: input.thread,
      readers: at.team ? 'team' : 'users',
      ...(await (async () => {
        const posts = await threadPosts(at.room, input.thread);
        return { posts, ...(posts.some((p) => p.tree) ? { treeDoor: TREE_DOOR } : {}) };
      })()),
    },
  };
}

// ISS-2081: one picture of a thread's message for the master, under the room's caps; refused by name past them
export async function readThreadImageAsMaster(
  actor: { userId: string; projectId: string },
  input: { thread: string; message: string; n?: number | undefined; rid?: string | undefined },
): Promise<Outcome<ImageRead>> {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  const { rooms, followed } = await masterReach(actor.projectId, input.rid);
  const nothing = 'Nothing was read.';
  if (input.rid && !rooms.some((r) => r.room.rid === input.rid)) {
    return roomRefusal(actor.projectId, input.rid, rooms, nothing);
  }
  const picture = { message: input.message, n: input.n, thread: input.thread };
  if (isCheckThread(input.thread)) {
    const notice = await checkNoticeRead(actor.projectId, rooms, input.rid, input.thread);
    if (notice && !notice.ok) return notice;
    if (notice) return readImage(notice.value.at.room, picture);
  }
  let at = await roomRecording(actor.projectId, rooms, input.rid, input.thread);
  if (!at) {
    const reach = await sharedReach(actor.projectId, followed, input.rid, input.thread, nothing);
    if (reach && !reach.ok) return reach;
    const open = rooms.filter((r) => !(followed.includes(r) && isShared(r.room)));
    if (reach?.ok) at = reach.value;
    else {
      const found = await roomOfThread(open, input.rid, input.thread, nothing);
      if (!found.ok) return found;
      at = found.value.at;
    }
  }
  return readImage(at.room, picture);
}

const CHAT_ID = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/);

const threadParam = zValidator(
  'param',
  z.object({ id: z.uuid(), thread: masterLedgerThreadSchema }),
  invalid(
    "invalid path: a project uuid, then the chat message id that opens the thread or a check notice's check:<name>:<firing>",
  ),
);

const threadQuery = zValidator(
  'query',
  z.strictObject({ rid: CHAT_ID.optional() }),
  invalid('invalid query: { rid?: the room the thread is in }'),
);

/** `GET /:id/support/master-posts/threads/:thread`: the thread's recent posts, read before a post. */
export function mountMasterThreadRoute(routes: Hono<{ Variables: AuthVars }>): void {
  routes.get(
    '/:id/support/master-posts/threads/:thread',
    threadParam,
    requiresOnParam('project.write', 'id'),
    threadQuery,
    async (c) => {
      const { id, thread } = c.req.valid('param');
      const out = await readThreadAsMaster(
        { userId: c.get('userId'), projectId: id },
        { thread, rid: c.req.valid('query').rid },
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
}

const imageQuery = zValidator(
  'query',
  z.strictObject({
    rid: CHAT_ID.optional(),
    message: CHAT_ID,
    n: z.coerce.number().int().min(1).max(20).optional(),
  }),
  invalid(
    'invalid query: { message: the chat message id that carries the picture, n?: which of its pictures (1..), rid?: the room the thread is in }',
  ),
);

export function mountMasterThreadImageRoute(routes: Hono<{ Variables: AuthVars }>): void {
  routes.get(
    '/:id/support/master-posts/threads/:thread/images',
    threadParam,
    requiresOnParam('project.write', 'id'),
    imageQuery,
    async (c) => {
      const { id, thread } = c.req.valid('param');
      const q = c.req.valid('query');
      const out = await readThreadImageAsMaster(
        { userId: c.get('userId'), projectId: id },
        { thread, message: q.message, n: q.n, rid: q.rid },
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
}

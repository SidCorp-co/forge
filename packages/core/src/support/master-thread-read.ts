// A master reads a users' thread before it posts there (ISS-1406, owner 2026-11-22: "check first;
// answer only the right matter at the right time"). In Forge-Feedback a master posted ten seconds
// after the room agent and contradicted it, and two more masters posted on matters the thread was
// not about: none of them could see what the thread had just been told. This door shows the
// thread's recent posts (who, when, what) in any room the master's post reaches (`masterReach`),
// across every binding's record of the group, each text screened as a master's post is.

import { masterLedgerThreadSchema } from '@forge/contracts/support-channel';
import { and, desc, gte, inArray, lt, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { forgeReads } from '../integrations/index.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { checkNoticeRead } from './check-notice-read.js';
import { carryOf, fileReadOf, pictureReadOf } from './file-read.js';
import { filesOfInput } from './files.js';
import { imagesOfInput, type RecordedImage } from './images.js';
import { roomOfThread, roomRecording, roomRefusal, TOOL } from './master-post.js';
import { scrubUnlessVoiced } from './master-voice.js';
import { type Answerer, answererIn } from './one-answerer.js';
import { no, type Outcome } from './outcome.js';
import { placedProjectsOf } from './placed-owner.js';
import { isShared, masterReach } from './post-reach.js';
import { isCheckThread } from './rules.js';
import { sharedReach } from './shared-thread.js';
import { type RoomRow, roomsOnRid } from './store.js';
import { TECHNICAL } from './technical-channel.js';
import { messageAt, threadsWithRecordsBefore } from './thread-window.js';
import { type TreeFact, treeFactsOf } from './tree-facts.js';

/** How many of the thread's newest posts are shown, and the most one read asks for (ISS-2288 c138). */
export const POSTS_SHOWN = 20;
export const POSTS_MAX = 200;
/** How many records are read per post shown: each member line is one per binding. */
const RECORDS_PER_POST = 6;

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
  message: string | null;
  images?: (RecordedImage & { read: string })[];
  imagesOmitted?: number;
  files?: { n: number; name: string; mime: string; size?: number; read: string }[];
  carry?: string;
  filesOmitted?: number;
  attached?: string[];
}

export interface MasterThreadRead {
  rid: string;
  thread: string;
  /** Who reads the room: its `users`, or the `team`. */
  readers: 'users' | 'team';
  /** Oldest first; a bot post a later one replaced in place shows as the one that stands. */
  posts: ThreadPost[];
  earlier?: string;
  later?: string;
  noMessage?: string;
  treeDoor?: string;
}

export const NO_MESSAGE =
  "`message: null`: that post's record holds no chat message id, so it cannot be named as `answer` or in `answers`; name the post after it that has one, or settle with `reason` alone";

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

function postOf(row: Row, rid: string, thread: string): RawPost | null {
  const at = row.at.toISOString();
  if (row.kind === 'message_in' && row.actorKind === 'member') {
    const text = textOf(row.input);
    const images = imagesOfInput(row.input);
    const files = filesOfInput(row.input);
    const claim = claimOf(row);
    const omitted = (row.input as { imagesOmitted?: unknown } | null)?.imagesOmitted;
    const filesOmitted = (row.input as { filesOmitted?: unknown } | null)?.filesOmitted;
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
          message: row.externalId,
          ...(images.length && row.externalId
            ? {
                images: images.map((image, i) => ({
                  ...image,
                  read: pictureReadOf(rid, thread, row.externalId as string, i + 1),
                })),
              }
            : {}),
          ...(files.length && row.externalId
            ? {
                files: files.map(({ name, mime, size }, i) => ({
                  n: i + 1,
                  name,
                  mime,
                  ...(size ? { size } : {}),
                  read: fileReadOf(rid, thread, row.externalId as string, i + 1),
                })),
                carry: carryOf(rid, row.externalId),
              }
            : {}),
          ...(typeof filesOmitted === 'number' && filesOmitted > 0 ? { filesOmitted } : {}),
          ...(typeof omitted === 'number' && omitted > 0 ? { imagesOmitted: omitted } : {}),
        };
  }
  if (row.kind === 'reply' && row.actorKind === 'session') {
    const text = textOf(row.input);
    return text === null
      ? null
      : { by: 'agent', projectId: row.roomProject, at, text, message: row.externalId };
  }
  if (row.kind === 'routed' && row.tool === TECHNICAL) {
    const text = textOf(row.input);
    return text === null || field(row.output, 'thread') !== thread
      ? null
      : { by: 'agent', projectId: row.roomProject, at, text, message: row.externalId };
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
          message: row.externalId,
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
    return field(row.output, 'posted') === true
      ? { by: 'core', at, text: line, message: null }
      : null;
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
  const windows = await threadWindows(room, threads, { shown });
  return new Map([...windows].map(([t, w]) => [t, w.posts]));
}

/** Where a read of one thread starts: its newest posts, those before a time, or from a message on. */
export interface ThreadWindow {
  shown: number;
  before?: Date | undefined;
  from?: Date | undefined;
}

export async function threadWindows(
  room: RoomRow,
  threads: readonly string[],
  window: ThreadWindow,
): Promise<Map<string, { posts: ThreadPost[]; earlier: boolean; later: boolean }>> {
  const { shown, before, from } = window;
  const cap = (shown + 1) * RECORDS_PER_POST;
  const asked = [...new Set(threads)];
  if (asked.length === 0) return new Map();
  const holders = await roomsOnRid(room.rid);
  const rooms = holders.some((r) => r.id === room.id) ? holders : [room, ...holders];
  const projectOf = new Map(rooms.map((r) => [r.id, r.projectId]));
  const raise = sql`${supportActions.kind} = 'routed' AND ${supportActions.tool} = ${TECHNICAL}
    AND ${supportActions.output} ->> 'rid' = ${room.rid}`;
  const placedIn = sql<string>`CASE WHEN ${raise} THEN ${supportActions.output} ->> 'thread'
    ELSE ${supportActions.thread} END`;
  const ranked = db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      thread: placedIn.as('thread'),
      kind: supportActions.kind,
      tool: supportActions.tool,
      actorKind: supportActions.actorKind,
      label: supportActions.actorLabel,
      input: supportActions.input,
      output: supportActions.output,
      externalId: supportActions.externalId,
      conversationId: supportActions.conversationId,
      at: supportActions.createdAt,
      rank: (from
        ? sql<number>`row_number() OVER (PARTITION BY ${placedIn} ORDER BY ${supportActions.createdAt} ASC)`
        : sql<number>`row_number() OVER (PARTITION BY ${placedIn} ORDER BY ${supportActions.createdAt} DESC)`
      ).as('rank'),
    })
    .from(supportActions)
    .where(
      and(
        or(
          and(
            inArray(
              supportActions.roomId,
              rooms.map((r) => r.id),
            ),
            inArray(supportActions.thread, asked),
          ),
          and(raise, inArray(sql`${supportActions.output} ->> 'thread'`, asked)),
        ),
        inArray(supportActions.kind, ['message_in', 'reply', 'routed', 'announced', 'refused']),
        before ? lt(supportActions.createdAt, before) : undefined,
        from ? gte(supportActions.createdAt, from) : undefined,
      ),
    )
    .as('ranked');
  const all = await db.select().from(ranked).where(lte(ranked.rank, cap)).orderBy(desc(ranked.at));
  const olderThan = from ? await threadsWithRecordsBefore(rooms, asked, from) : new Set<string>();
  const placed = await placedProjectsOf(
    all.filter((r) => r.kind === 'message_in' && r.actorKind === 'member'),
  );
  // oldest first; a post with a message id already shown is the same message: a member line each
  // binding recorded, or a bot post a later one replaced in place (`one-voice.ts`)
  const newestOf = new Map<string, RawPost[]>();
  const edges = new Map<string, { earlier: boolean; later: boolean }>();
  for (const thread of asked) {
    const records = all.filter((r) => r.thread === thread);
    const capped = records.length >= cap;
    const byMessage = new Map<string, number>();
    const posts: RawPost[] = [];
    for (const r of records.reverse()) {
      const post = postOf(
        {
          ...r,
          roomProject: projectOf.get(r.roomId) ?? room.projectId,
          ...(placed.get(r.id) ? { placedOn: placed.get(r.id) } : {}),
        },
        room.rid,
        thread,
      );
      if (!post) continue;
      const held = r.externalId ? byMessage.get(r.externalId) : undefined;
      if (held !== undefined) {
        if (post.by !== 'member') posts[held] = { ...post, at: posts[held]?.at ?? post.at };
        continue;
      }
      if (r.externalId) byMessage.set(r.externalId, posts.length);
      posts.push(post);
    }
    const more = posts.length > shown || capped;
    newestOf.set(thread, from ? posts.slice(0, shown) : posts.slice(-shown));
    edges.set(
      thread,
      from
        ? { earlier: olderThan.has(thread), later: more }
        : { earlier: more, later: before !== undefined },
    );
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
  const out = new Map<string, { posts: ThreadPost[]; earlier: boolean; later: boolean }>();
  for (const [thread, own] of newestOf) {
    const posts = await Promise.all(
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
    );
    out.set(thread, { posts, ...(edges.get(thread) ?? { earlier: false, later: false }) });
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
  input: {
    thread: string;
    rid?: string | undefined;
    n?: number | undefined;
    before?: Date | undefined;
    message?: string | undefined;
  },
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
    const reach = await sharedReach(
      actor.projectId,
      followed,
      input.rid,
      input.thread,
      nothing,
      true,
    );
    if (reach && !reach.ok) return reach;
    const open = rooms.filter((r) => !(followed.includes(r) && isShared(r.room)));
    if (reach?.ok) at = reach.value;
    else {
      const found = await roomOfThread(open, input.rid, input.thread, nothing);
      if (!found.ok) return found;
      at = found.value.at;
    }
  }
  const shown = input.n ?? POSTS_SHOWN;
  const from = input.message ? await messageAt(at.room, input.thread, input.message) : undefined;
  if (from === null) {
    return no(
      'SUPPORT_MESSAGE_UNKNOWN',
      '/message',
      `thread ${input.thread} of ${at.room.rid} records no message ${input.message}: name the chat message id a post of this thread shows as \`message\`, or read the thread's newest posts with no \`message\`. ${nothing}`,
    );
  }
  const read = (
    await threadWindows(at.room, [input.thread], { shown, before: input.before, from })
  ).get(input.thread) ?? { posts: [], earlier: false, later: false };
  const { posts } = read;
  const door = `GET /api/projects/${actor.projectId}/support/master-posts/threads/${input.thread}?rid=${at.room.rid}`;
  const first = posts[0];
  return {
    ok: true,
    value: {
      rid: at.room.rid,
      thread: input.thread,
      readers: at.team ? 'team' : 'users',
      posts,
      ...(read.earlier && first
        ? {
            earlier: `older posts were left out: ${door}&before=${encodeURIComponent(first.at)}&n=${shown} (n up to ${POSTS_MAX}), or &message=<id> to read from a message on`,
          }
        : {}),
      ...(read.later ? { later: `newer posts were left out: ${door}` } : {}),
      ...(posts.some((p) => p.message === null) ? { noMessage: NO_MESSAGE } : {}),
      ...(posts.some((p) => p.tree) ? { treeDoor: TREE_DOOR } : {}),
    },
  };
}

export const CHAT_ID = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/);

export const threadParam = zValidator(
  'param',
  z.object({ id: z.uuid(), thread: masterLedgerThreadSchema }),
  invalid(
    "invalid path: a project uuid, then the chat message id that opens the thread or a check notice's check:<name>:<firing>",
  ),
);

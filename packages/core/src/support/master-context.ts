// What a master reads before it answers in a room (ISS-1885, REQ-128 revision 6, BC-8, BC-9 and BC-10): one
// read, called by the master when it judges it needs it, never fed to it. It shows the thread's first
// message, the messages its lines quote, the files already attached to the feedback and issues the
// thread became (`master-context-thread.ts`), its newest posts with the thread read that shows them whole,
// and every group the project sits in, the technical
// group (Forge-Communicate) among them, so an answer stands on what was settled about the same matter
// there and on files the sender already sent. With them, what the room tools recorded for each group
// (members and roles, notes, common questions) and the summaries kept, so a role or note written in
// one turn is read in a later one, in this room or another. Read only: it posts nothing and decides nothing.
//
// A group the product's users read is shown to the master for reasoning, never to be quoted into
// another room (BC-16): each group says who reads it. Every text passes the room's own secret scrub,
// as the thread read does. Another project's shared operations room shows this project's own thread
// alone (ISS-1242).

import { masterLedgerThreadSchema } from '@forge/contracts/support-channel';
import { SUPPORT_KEPT_PREFIX } from '@forge/contracts/support-keep';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/client.js';
import { knowledgeEntries } from '../db/schema-knowledge.js';
import { supportActions } from '../db/schema-support.js';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { actorFor, projectResource, requireCan, requiresOnParam } from '../permissions/index.js';
import { mountCarryRoute } from './carry-route.js';
import { sessionChannelView } from './channel-read.js';
import { checkNoticeRead } from './check-notice-read.js';
import { type PostedFile, postedInThread } from './file-read.js';
import { readersOf } from './grants.js';
import { linkedTo } from './master-context-linked.js';
import {
  asLine,
  type ContextLine,
  clip,
  type LinkedItem,
  type QuotedMessage,
  quotedIn,
  rootOf,
} from './master-context-thread.js';
import { mountMasterDraftRoutes } from './master-draft-route.js';
import { mountMasterFixRoutes } from './master-fix-route.js';
import { mountMasterLedgerRoutes } from './master-ledger-routes.js';
import { roomOfThread, roomRecording, roomRefusal } from './master-post.js';
import { mountMasterRecordRoutes } from './master-record-route.js';
import { mountMasterThreadFileRoute, mountMasterThreadImageRoute } from './master-thread-files.js';
import { threadPosts } from './master-thread-read.js';
import { mountMasterThreadRoute } from './master-thread-route.js';
import { scrubUnlessVoiced } from './master-voice.js';
import type { Outcome } from './outcome.js';
import { isShared, masterReach, type Postable } from './post-reach.js';
import { mountRoomDecisionRoutes } from './room-decision-route.js';
import { recentThreadsNamed } from './room-reads.js';
import { ROOM_SESSION_THREAD } from './room-session-watch.js';
import { isCheckThread, QUESTION_THREAD_PREFIX, REPLAY_THREAD } from './rules.js';
import { sharedReach } from './shared-thread.js';
import { STALL_THREAD_PREFIX } from './stall-wake.js';
import { type RoomRow, roomsOnRid } from './store.js';
import { projectThreadOfRoom, TOP_LEVEL } from './thread.js';
import { mountTierApprovalRoutes } from './tier-approval.js';

/** How many recent threads of each other group are shown, with how many of their newest lines. */
const GROUP_THREADS = 5;
const GROUP_LINES = 3;
/** How many of the named thread's newest posts the answer carries (ISS-2288 c117). */
const RECENT_LINES = 10;
/** One group line, clipped for a glance; the thread read shows a line whole. */
const LINE_CLIP = 400;
/** How many lines a search over the groups returns. */
const MATCHES_MAX = 12;

/** The prefix of the notice thread core opens to hand an owed task (`thread.ts:actingThread`). */
const OWED_THREAD_PREFIX = 'owed-';

/** The threads core writes under itself, not people's: the top level, the session check, the missed-message replay, a stall wake and a Forge question handed to the room. */
export const SYNTHETIC_THREADS = {
  exact: [TOP_LEVEL, ROOM_SESSION_THREAD, REPLAY_THREAD],
  prefix: [STALL_THREAD_PREFIX, QUESTION_THREAD_PREFIX, OWED_THREAD_PREFIX],
} as const;

type Actor = { userId: string; projectId: string };

export interface GroupThread {
  thread: string;
  asker: string | null;
  lastAt: string;
  feedback: string[];
  last: ContextLine[];
}

export interface ContextGroup {
  rid: string;
  kind: string;
  /** Who reads it: `users` or the `team`. A `team` group is for reasoning, never quoted to users. */
  readers: 'users' | 'team';
  /** True for a room the project only follows (a channel agent's group or the shared operations room). */
  followed: boolean;
  threads: GroupThread[];
}

export interface GroupMatch extends ContextLine {
  rid: string;
  thread: string;
  readers: 'users' | 'team';
}

/** What the project's people recorded for one group: who is in it and what to ask them, the notes and the common questions. */
export interface GroupRecord {
  rid: string;
  members: {
    username: string;
    roles: string[];
    state: string;
    askFor: string | null;
    address: string | null;
  }[];
  /** Rules and notebook entries (decisions, waits) the master or a person wrote with the room tools. */
  notes: { kind: string; text: string; author: string | null; recheck: string | null }[];
  commonIssues: { question: string; answer: string }[];
}

/** A summary a room agent kept with `keep` (no door writes one now; a master's note is `records.notes`): a fact of the project with where it applies. */
export interface KeptSummary {
  slug: string;
  title: string;
  scope: string | null;
  confidence: string;
  updatedAt: string;
  learned: string;
}

export interface MasterContext {
  rid: string | null;
  thread: string | null;
  readers: 'users' | 'team' | null;
  /** The thread's first message, where the thread has one. */
  root: ContextLine | null;
  /** The named thread's newest posts, oldest first, each clipped (ISS-2288 c117). */
  recent: ContextLine[];
  /** The thread read that shows the thread's posts whole, as a call that works; null with no thread. */
  threadRead: string | null;
  /** What the lines of the thread quote, newest first, at most five. */
  quoted: QuotedMessage[];
  /** The feedback and issues this thread became, each with the files already attached. */
  linked: LinkedItem[];
  posted: PostedFile[];
  /** Every group the project sits in, the thread's own among them. */
  groups: ContextGroup[];
  /** What was recorded for each group the project reaches, read back across them (BC-10). */
  records: GroupRecord[];
  /** The project's kept summaries, newest first. */
  kept: KeptSummary[];
  /** The lines of those groups that say `q`, where `q` was asked. */
  matches?: GroupMatch[];
}

/** Who reads a group: the team where the room is team-only or its binding says `readers: team`, else the users. */
async function readersOfPostable(at: Postable): Promise<'users' | 'team'> {
  return at.team || (await readersOf(at.room)) === 'team' ? 'team' : 'users';
}

/** The thread of a followed shared operations room this project may see: its own, alone (ISS-1242). */
async function seenThreads(
  at: Postable,
  projectId: string,
  followed: boolean,
): Promise<string[] | null> {
  if (!(followed && isShared(at.room))) return null;
  const own = await projectThreadOfRoom(at.room, projectId);
  return own ? [own] : [];
}

async function groupOf(
  at: Postable,
  projectId: string,
  followed: boolean,
): Promise<ContextGroup | null> {
  const only = await seenThreads(at, projectId, followed);
  if (only?.length === 0) return null;
  const recent = await recentThreadsNamed(
    at.room.id,
    GROUP_THREADS,
    only ?? undefined,
    SYNTHETIC_THREADS,
  );
  const threads: GroupThread[] = [];
  for (const t of recent) {
    const posts = await threadPosts(at.room, t.thread, GROUP_LINES);
    threads.push({
      thread: t.thread,
      asker: t.asker,
      lastAt: t.lastAt.toISOString(),
      feedback: t.feedback,
      last: posts.map((p) => asLine({ ...p, text: clip(p.text, LINE_CLIP) })),
    });
  }
  return {
    rid: at.room.rid,
    kind: at.room.kind,
    readers: await readersOfPostable(at),
    followed,
    threads,
  };
}

const KEPT_SHOWN = 10;
const KEPT_CLIP = 600;

/** The summaries kept for the project, newest first, each clipped. */
async function keptOf(projectId: string): Promise<KeptSummary[]> {
  const rows = await db
    .select()
    .from(knowledgeEntries)
    .where(
      and(
        eq(knowledgeEntries.projectId, projectId),
        sql`${knowledgeEntries.slug} LIKE ${`${SUPPORT_KEPT_PREFIX}%`}`,
        sql`${knowledgeEntries.archivedAt} IS NULL`,
      ),
    )
    .orderBy(desc(knowledgeEntries.updatedAt))
    .limit(KEPT_SHOWN);
  return rows.map((r) => ({
    slug: r.slug,
    title: r.title,
    scope: r.scope,
    confidence: r.confidence,
    updatedAt: r.updatedAt.toISOString(),
    learned: clip(r.body, KEPT_CLIP),
  }));
}

/** The channel record of one group: members and roles, notes, common questions (the room tools' read). */
async function recordOf(room: RoomRow): Promise<GroupRecord> {
  const view = await sessionChannelView(room.projectId, room.rid);
  return {
    rid: room.rid,
    members: view.memberRows.map((m) => ({
      username: m.username,
      roles: m.roles,
      state: m.state,
      askFor: m.askFor,
      address: m.address,
    })),
    notes: view.ruleRows.map((r) => ({
      kind: r.kind,
      text: r.text,
      author: r.author,
      recheck: r.recheck,
    })),
    commonIssues: view.commonIssueRows.map((c) => ({ question: c.question, answer: c.answer })),
  };
}

/** The lines of every group the project reaches that say `q`, newest first. */
async function matchesIn(
  groups: readonly { at: Postable; followed: boolean }[],
  projectId: string,
  q: string,
): Promise<GroupMatch[]> {
  const out: GroupMatch[] = [];
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  for (const { at, followed } of groups) {
    const only = await seenThreads(at, projectId, followed);
    if (only?.length === 0) continue;
    const rows = await db
      .select({
        thread: supportActions.thread,
        kind: supportActions.kind,
        label: supportActions.actorLabel,
        id: supportActions.externalId,
        at: supportActions.createdAt,
        text: sql<string>`${supportActions.input}->>'text'`,
      })
      .from(supportActions)
      .where(
        and(
          eq(supportActions.roomId, at.room.id),
          inArray(supportActions.kind, ['message_in', 'reply', 'routed']),
          sql`${supportActions.input}->>'text' ILIKE ${like}`,
          ...(only ? [inArray(supportActions.thread, only)] : []),
        ),
      )
      .orderBy(desc(supportActions.createdAt))
      .limit(MATCHES_MAX);
    for (const r of rows) {
      out.push({
        rid: at.room.rid,
        thread: r.thread,
        readers: await readersOfPostable(at),
        ...asLine(
          {
            by: r.kind === 'message_in' ? 'member' : r.kind === 'routed' ? 'master' : 'agent',
            name: r.label ?? undefined,
            at: r.at.toISOString(),
            text: clip(await scrubUnlessVoiced(at.room, r.text), LINE_CLIP),
          },
          r.id ?? undefined,
        ),
      });
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MATCHES_MAX);
}

/**
 * What the project's master reads before it answers (BC-8, BC-9): for the thread it names, the first
 * message, what its lines quote and the files already attached to what it became; for the project, every
 * other group it sits in, and with `q` the lines of those groups that say it. Refused by name for a room
 * or thread the master's post would not reach.
 */
export async function readContextAsMaster(
  actor: Actor,
  input: { rid?: string | undefined; thread?: string | undefined; q?: string | undefined },
): Promise<Outcome<MasterContext>> {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  const { rooms, followed, own } = await masterReach(actor.projectId, input.rid);
  const nothing = 'Nothing was read.';
  if (input.rid && !rooms.some((r) => r.room.rid === input.rid)) {
    return roomRefusal(actor.projectId, input.rid, rooms, nothing);
  }
  let at: Postable | null = null;
  let notice: ContextLine | null = null;
  if (input.thread && isCheckThread(input.thread)) {
    const held = await checkNoticeRead(actor.projectId, rooms, input.rid, input.thread);
    if (held && !held.ok) return held;
    if (held) {
      at = held.value.at;
      notice = held.value.lines[0] ?? null;
    }
  }
  if (input.thread && !at) {
    at = await roomRecording(actor.projectId, rooms, input.rid, input.thread);
    if (!at) {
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
  }
  const everyRoom = (await Promise.all(rooms.map((r) => roomsOnRid(r.room.rid)))).flat();
  const reachable = [...new Map(everyRoom.map((r) => [r.id, r])).values()];
  const base: MasterContext = {
    rid: at?.room.rid ?? null,
    thread: input.thread ?? null,
    readers: at ? await readersOfPostable(at) : null,
    root: null,
    recent: [],
    threadRead: null,
    quoted: [],
    linked: [],
    posted: [],
    groups: [],
    records: [],
    kept: await keptOf(actor.projectId),
  };
  if (at && input.thread) {
    base.root = notice ?? (await rootOf(at.room, input.thread));
    const recent = await threadPosts(at.room, input.thread, RECENT_LINES);
    base.recent = recent.map((p) =>
      asLine({ ...p, text: clip(p.text, LINE_CLIP) }, p.message ?? undefined),
    );
    base.threadRead = `GET /api/projects/${actor.projectId}/support/master-posts/threads/${input.thread}?rid=${at.room.rid}`;
    const holders = await roomsOnRid(at.room.rid);
    const here = holders.some((r) => r.id === at.room.id) ? holders : [at.room, ...holders];
    base.quoted = await quotedIn(reachable, at.room, input.thread);
    base.linked = await linkedTo(actor.projectId, here, input.thread);
    base.posted = await postedInThread(here, at.room.rid, input.thread);
  }
  const others = [
    ...own.map((o) => ({ at: o, followed: false })),
    ...followed.map((f) => ({ at: f, followed: true })),
  ];
  // the room asked about is a group too (ISS-2288 c117); only its records and matches are read apart
  for (const g of others) {
    const group = await groupOf(g.at, actor.projectId, g.followed);
    if (group) base.groups.push(group);
  }
  const apart = others.filter((g) => g.at.room.id !== at?.room.id);
  // the records of the thread's group and of every other group: a role or note written in one is read in another
  const recorded = [...(at ? [at] : []), ...apart.map((o) => o.at)];
  for (const r of recorded) {
    if (r.team && isShared(r.room)) continue;
    base.records.push(await recordOf(r.room));
  }
  if (input.q) base.matches = await matchesIn(apart, actor.projectId, input.q);
  return { ok: true, value: base };
}

const CHAT_ID = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/);

/** `GET /:id/support/context`: what the master reads before it answers (BC-8, BC-9). */
export function mountMasterReadRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  mountMasterThreadRoute(routes);
  mountMasterThreadImageRoute(routes);
  mountMasterThreadFileRoute(routes);
  mountCarryRoute(routes);
  mountMasterRecordRoutes(routes);
  mountTierApprovalRoutes(routes);
  mountMasterFixRoutes(routes);
  mountMasterLedgerRoutes(routes);
  mountMasterDraftRoutes(routes);
  mountRoomDecisionRoutes(routes);
  routes.get(
    '/:id/support/context',
    zValidator('param', z.object({ id: z.uuid() }), invalid('invalid path: a project uuid')),
    requiresOnParam('project.write', 'id'),
    zValidator(
      'query',
      z.strictObject({
        rid: CHAT_ID.optional(),
        thread: masterLedgerThreadSchema.optional(),
        q: z.string().trim().min(2).max(100).optional(),
      }),
      invalid(
        "invalid query: { rid?: the room, thread?: the chat message id that opens the thread or a check notice's check:<name>:<firing>, q?: words to find in the project's other groups }",
      ),
    ),
    async (c) => {
      const out = await readContextAsMaster(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('query'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
}

import { type ContentLanguageView, contentLanguageBlock } from '@forge/contracts/content-language';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  type ReceiverPlan,
  type ReceiverState,
  readMessages,
  readMessagesInRange,
  receiverStateOf,
  type StoredConversationMessage,
} from '../conversations/index.js';
import { db } from '../db/client.js';
import { conversationMessages } from '../db/schema-conversations.js';
import { getGuide } from '../guides/index.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { listSecretNames } from '../project-config/index.js';
import { deciderOpenNote } from './decider-open-note.js';
import {
  CHANGES_SECTIONS_MAX_BYTES,
  GROWN_TURN_BYTES,
  OTHER_THREADS_SHARE,
  sectionCaps,
} from './receiver-budget.js';
import { placeFactsOf, WAITS_LINE } from './receiver-facts.js';
import { projectReadsThread } from './shared-thread.js';
import type { ActionRow, RoomRow } from './store.js';
import { projectThreadOfRoom } from './thread.js';

export const RECEIVER_GUIDE = 'room-receiver';

export const INCIDENT_TEACHING =
  'A person’s complaint about the room’s agent, or “the answer was given already”, is an incident: record it in this turn, support.tree { thread, door: "incident", payload: { signal, messages } } (guide room-receiver, section 8).';

// whose a message is, taught as it places: delivery follows the placement (ISS-2193)
export const BELONGING_TEACHING =
  'In the `receiver` line, a thread that carries `project` is that project’s recorded thread: a message inside it belongs to that project unless it plainly concerns another. When you are unsure, name both projects.';

const TURNS_SHOWN = 30;
const COLLECT_TURNS_SHOWN = 80;
// a message to place is read for use (a key given in chat): whole to its bound, then a pointer
const CONTEXT_CLIP = 1200;
export const PLACE_CLIP = 16_000;
// the messages to place of one thread share this many characters: each is whole to PLACE_CLIP while the share lasts, then to CONTEXT_CLIP with the branch call
export const PLACE_TURN_MAX_CHARS = 20_000;

const clip = (m: StoredConversationMessage, thread: string, cap: number): string => {
  if (m.content.length <= cap) return m.content;
  const call = `support.tree {"thread":"${thread}","door":"branch","payload":{"message":"${m.id}"}}, read message.content`;
  return `${m.content.slice(0, cap)}\n[clipped: ${cap} of ${m.content.length} characters; the whole message is at ${call}]`;
};

const said = (m: StoredConversationMessage): string =>
  JSON.stringify({
    said: m.id,
    message: m.externalId,
    by: m.role === 'user' ? 'member' : m.role === 'assistant' ? "the room's agent" : 'record',
    ...(m.role === 'user' ? { person: m.authorKey, name: m.authorLabel } : {}),
    at: m.createdAt.toISOString(),
  });

const carriedBy = (owed: readonly ActionRow[], m: StoredConversationMessage) => {
  const input = owed.find((r) => r.externalId === m.externalId)?.input;
  const { images, files, capped } = (input ?? {}) as {
    images?: unknown[];
    files?: { name: string }[];
    capped?: number;
  };
  return {
    ...(images?.length ? { pictures: images.length } : {}),
    ...(files?.length ? { files: files.map((f) => f.name) } : {}),
    ...(capped ? { overPerMinuteCap: capped } : {}),
  };
};

export {
  ASKS_MAX_BYTES,
  CHANGES_SECTIONS_MAX_BYTES,
  DECISIONS_MAX_BYTES,
  GROWN_TURN_BYTES,
  OTHER_THREADS_SHARE,
  POINTS_MAX_BYTES,
  TURNS_MAX_BYTES,
} from './receiver-budget.js';

const bytes = (s: string): number => Buffer.byteLength(s);

interface Within {
  text: string;
  bytes: number;
}

function within(
  lines: readonly { line: string; id: string }[],
  max: number,
  keep: 'head' | 'tail',
  readAt: string,
): Within {
  const kept: string[] = [];
  const left: string[] = [];
  let used = 0;
  for (const l of keep === 'tail' ? [...lines].reverse() : lines) {
    if (used + bytes(l.line) + 1 > max && kept.length > 0) left.push(l.id);
    else {
      kept.push(l.line);
      used += bytes(l.line) + 1;
    }
  }
  if (keep === 'tail') kept.reverse();
  const note = left.length
    ? `[${left.length} more left out to keep this turn short (${left.slice(0, 40).join(', ')}${left.length > 40 ? ', …' : ''}): ${readAt}]`
    : '';
  const text = [
    ...(keep === 'tail' && note ? [note] : []),
    ...kept,
    ...(keep === 'head' && note ? [note] : []),
  ].join('\n');
  return { text, bytes: bytes(text) };
}

function cutShort(left: ReceiverState['leftOut'], readAt: string): string[] {
  if (!left) return [];
  const named = [
    [left.points, 'older points of this thread'],
    [left.otherThreads, "older points of the room's other threads"],
    [left.openAsks, 'older open asks'],
    [left.decisions, 'older decisions'],
  ]
    .flatMap(([n, what]) => (n ? [`${n} ${what}`] : []))
    .join(', ');
  return [`This thread's record is cut short: ${named} are not listed above. ${readAt}.`];
}

const section = (title: string, f: Within, empty: boolean): string =>
  `${title}:\n${empty ? '(none)' : f.text}`;

export const DECISION_HOLDS_LINE =
  'If a call is refused TREE_DECISION_HOLDS, a person stated that decision and it stands: do not retry the replacement, place the message as a detail that says it disagrees, and go on. Once every message is placed, end the turn with the one word "placed": nobody reads a closing summary, and the room waits while you write it.';

// a session holds the guide from its first turn: later turns carry this line instead
export const GUIDE_KEPT_LINE = `The room-receiver guide came with this session's first turn and still binds you: place every message under "Place now" by it. ${DECISION_HOLDS_LINE}`;

export const CHANGES_ONLY_LINE = (since: string): string =>
  `This turn carries only what changed since your last turn (${since}): the new messages, the points and decisions touched since, and every open ask. What your earlier turns carried still stands; a decision that stopped standing is not repeated. To read a point's branch or a message's path in full, call the tree door "branch" (by node or message); "precedents" reads the standing decisions of a kind.`;

export interface ChannelProject {
  id: string;
  slug: string;
  name: string | null;
}

const OWED_LEAD_TURNS = 3;

/** The seq ranges one turn reads: one while it fits a read, else each owed message with the turns leading to it. */
function rangesOf(owed: readonly number[]): { firstSeq: number; lastSeq: number }[] {
  const [first = 0] = owed;
  const from = Math.max(0, first - TURNS_SHOWN / 2);
  const to = owed[owed.length - 1] ?? first;
  if (to - from < COLLECT_TURNS_SHOWN) return [{ firstSeq: from, lastSeq: to }];
  const ranges = [{ firstSeq: from, lastSeq: first }];
  for (const seq of owed.slice(1)) {
    const lead = Math.max(0, seq - OWED_LEAD_TURNS);
    const open = ranges[ranges.length - 1];
    if (open && lead <= open.lastSeq + 1) open.lastSeq = seq;
    else ranges.push({ firstSeq: lead, lastSeq: seq });
  }
  return ranges;
}

// the last turns of a thread; a collected chunk older than them is read where each of its messages sits
async function turnsOf(
  conversation: string,
  rows: readonly ActionRow[],
): Promise<{ turns: StoredConversationMessage[]; apart: boolean }> {
  const last = await readMessages(conversation, TURNS_SHOWN);
  const externals = rows.flatMap((r) => (r.externalId ? [r.externalId] : []));
  const isOwed = (m: StoredConversationMessage) =>
    m.role === 'user' && externals.includes(m.externalId ?? '');
  if (last.filter(isOwed).length >= rows.length) return { turns: last, apart: false };
  const seqs = await db
    .select({ seq: conversationMessages.seq })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversation),
        eq(conversationMessages.role, 'user'),
        inArray(conversationMessages.externalId, externals),
      ),
    )
    .orderBy(asc(conversationMessages.seq));
  if (seqs.length === 0) return { turns: last, apart: false };
  const ranges = rangesOf(seqs.map((s) => s.seq));
  const read = await Promise.all(
    ranges.map((r) =>
      readMessagesInRange(conversation, {
        ...r,
        limit: r.lastSeq - r.firstSeq + 1,
        order: 'oldest-first',
      }),
    ),
  );
  return { turns: read.flat(), apart: ranges.length > 1 };
}

/** The project each thread of the room is recorded as, from the binding: the fact the master side reads (`thread.ts:projectThreadOfRoom`). */
async function recordedProjectsOf(
  room: RoomRow,
  projects: readonly ChannelProject[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const p of projects) {
    const thread = await projectThreadOfRoom(room, p.id);
    if (thread) out.set(thread, [...(out.get(thread) ?? []), p.id]);
  }
  return out;
}

const recordedOf = (ids: readonly string[] | undefined) =>
  !ids || ids.length === 0 ? {} : ids.length === 1 ? { project: ids[0] } : { projects: ids };

/** What each candidate project can do with a thread: whether its master reads it, and which credentials it holds, by name (ISS-2227). */
export interface ProjectReach {
  project: string;
  reads: boolean;
  credentials: string[];
}

const CREDENTIALS_SHOWN = 30;

async function reachOf(
  room: RoomRow,
  projects: readonly ChannelProject[],
  threads: readonly { thread: string }[],
): Promise<Map<string, ProjectReach[]>> {
  const out = new Map<string, ProjectReach[]>();
  if (projects.length < 2) return out;
  const held = new Map<string, string[]>();
  for (const p of projects) {
    const names = await listSecretNames(p.id).catch(() => []);
    held.set(p.id, [...new Set(names.map((n) => n.name))].slice(0, CREDENTIALS_SHOWN));
  }
  for (const t of threads) {
    out.set(
      t.thread,
      await Promise.all(
        projects.map(async (p) => ({
          project: p.id,
          reads: await projectReadsThread(room, t.thread, p.id),
          credentials: held.get(p.id) ?? [],
        })),
      ),
    );
  }
  return out;
}

const receiverLineOf = (
  room: RoomRow,
  projects: readonly ChannelProject[],
  threads: readonly { thread: string; conversation: string }[],
  projectsOfThreadId: ReadonlyMap<string, readonly string[]>,
  reach: ReadonlyMap<string, ProjectReach[]> = new Map(),
): string =>
  JSON.stringify({
    receiver: {
      room: room.id,
      home: room.projectId,
      projects,
      rid: room.rid,
      threads: threads.map((t) => ({
        thread: t.thread,
        conversation: t.conversation,
        ...recordedOf(projectsOfThreadId.get(t.thread)),
        ...(reach.has(t.thread) ? { reach: reach.get(t.thread) } : {}),
      })),
    },
  });

export async function receiverTurnText(
  room: RoomRow,
  owed: readonly ActionRow[],
  projects: readonly ChannelProject[],
  plan: ReceiverPlan = { guide: true, since: null, threads: [] },
  language: ContentLanguageView | null = null,
): Promise<{ text: string; threads: string[] }> {
  const opening = plan.guide;
  const guide = opening ? await getGuide(RECEIVER_GUIDE, room.projectId) : null;
  if (opening && !guide) throw new Error(`support: the guide ${RECEIVER_GUIDE} is not registered`);
  const conversations = [
    ...new Set(owed.flatMap((r) => (r.conversationId ? [r.conversationId] : []))),
  ];
  const threads = conversations.map((conversation) => {
    const rows = owed.filter((r) => r.conversationId === conversation);
    return { conversation, thread: rows[0]?.thread ?? '', rows };
  });
  const words = (m: StoredConversationMessage, thread: string, cap: number) =>
    `${said(m)}\n${markUntrusted(clip(m, thread, cap), { source: 'a room thread' })}`;
  const projectsOfThreadId = await recordedProjectsOf(room, projects);
  const delta = (conversation: string) =>
    plan.since !== null && plan.threads.includes(conversation) ? plan.since : null;
  const parts: string[] = [
    guide ? `${DECISION_HOLDS_LINE}\n\n${guide.body}` : GUIDE_KEPT_LINE,
    ...(language ? [contentLanguageBlock(language, 'artifact')] : []),
    ...(plan.since === null ? [] : [CHANGES_ONLY_LINE(plan.since)]),
    receiverLineOf(
      room,
      projects,
      threads,
      projectsOfThreadId,
      await reachOf(room, projects, threads),
    ),
    INCIDENT_TEACHING,
    BELONGING_TEACHING,
    WAITS_LINE,
  ];
  const sizes = { place: 0, points: 0, asks: 0, decisions: 0, turns: 0, messages: 0 };
  for (const t of threads) {
    const since = delta(t.conversation);
    const caps = sectionCaps(since !== null, threads.length);
    const [state, { turns, apart }] = await Promise.all([
      receiverStateOf(t.conversation, since),
      turnsOf(t.conversation, t.rows),
    ]);
    const externals = new Set(t.rows.map((r) => r.externalId));
    const toPlace = turns.filter((m) => m.role === 'user' && externals.has(m.externalId));
    if (toPlace.length < t.rows.length) {
      throw new Error(
        `support: ${t.rows.length - toPlace.length} of ${t.rows.length} messages to place are not recorded in thread ${t.thread}`,
      );
    }
    const placing = new Set(toPlace.map((m) => m.id));
    const door = (payload: string) =>
      `read with support.tree {"thread":"${t.thread}","door":"branch","payload":${payload}}`;
    const lines = <T>(rows: readonly T[], id: (r: T) => string) =>
      rows.map((r) => ({ line: JSON.stringify(r), id: id(r) }));
    const otherLimit = Math.floor(OTHER_THREADS_SHARE * caps.points);
    const otherWithin = within(
      lines(state.otherThreads, (p) => p.node),
      otherLimit,
      'tail',
      door('{"node":"<node id>"}'),
    );
    const other = {
      text: state.otherThreads.length
        ? `Open points of this room's other threads (a case may span threads: attach to one, or reparent):\n${otherWithin.text}`
        : '',
      bytes: state.otherThreads.length ? otherWithin.bytes : 0,
    };
    const points = within(
      lines(state.points, (p) => p.node),
      Math.max(caps.points - other.bytes, 1_000),
      'tail',
      door('{"node":"<node id>"}'),
    );
    const asks = within(
      lines(state.openAsks, (a) => a.ask),
      caps.asks,
      'head',
      `read with support.tree {"thread":"${t.thread}","door":"branch","payload":{"message":"<message id>"}}, its openAsks`,
    );
    const decisions = within(
      lines(state.decisions, (d) => d.decision),
      caps.decisions,
      'head',
      `read with support.tree {"thread":"${t.thread}","door":"precedents"}`,
    );
    const productQuestions = await deciderOpenNote(room.rid, t.thread);
    const facts = await placeFactsOf(room, t, toPlace, placing);
    const shown = turns.filter(
      (m) => !placing.has(m.id) && (since === null || m.createdAt.toISOString() > since),
    );
    const history = within(
      shown.map((m) => ({ line: words(m, t.thread, CONTEXT_CLIP), id: m.id })),
      caps.turns,
      'tail',
      door('{"message":"<message id>"}'),
    );
    let shareLeft = PLACE_TURN_MAX_CHARS;
    const placeText = toPlace
      .map((m, i) => {
        const later = (toPlace.length - 1 - i) * CONTEXT_CLIP;
        const cap = Math.min(PLACE_CLIP, Math.max(CONTEXT_CLIP, shareLeft - later));
        shareLeft -= Math.min(m.content.length, cap);
        const head = {
          place: m.id,
          message: m.externalId,
          thread: t.thread,
          ...facts.headOf(m),
          ...carriedBy(t.rows, m),
        };
        return `${JSON.stringify(head)}\n${words(m, t.thread, cap)}`;
      })
      .join('\n');
    sizes.place += bytes(placeText);
    sizes.messages += toPlace.length;
    sizes.points += points.bytes + other.bytes;
    sizes.asks += asks.bytes;
    sizes.decisions += decisions.bytes;
    sizes.turns += history.bytes;
    parts.push(
      JSON.stringify({ thread: t.thread, conversation: t.conversation }),
      section(
        since
          ? 'Points touched since your last turn, oldest touched first'
          : 'Points of this thread, oldest touched first',
        points,
        state.points.length === 0,
      ),
      ...(other.text ? [other.text] : []),
      section('Asks a person has not answered', asks, state.openAsks.length === 0),
      ...(productQuestions ? [productQuestions] : []),
      section(
        since ? 'Decisions made since your last turn' : 'Decisions that stand',
        decisions,
        state.decisions.length === 0,
      ),
      `${since ? 'Turns of the thread since your last turn' : 'Earlier turns of the thread'}:\n${
        shown.length ? history.text : '(none)'
      }${apart ? `\n[these messages sit far apart: the turns between them are left out, ${door('{"message":"<message id>"}')}]` : ''}`,
      ...cutShort(state.leftOut, door('{"node":"<node id>"}')),
      ...facts.lines,
      `Place now (thread ${t.thread}):\n${placeText}`,
    );
  }
  const total = parts.reduce((n, p) => n + bytes(p), 0);
  if (plan.since !== null && total > GROWN_TURN_BYTES) {
    parts.splice(
      2,
      0,
      `This turn is larger than a changes-only turn usually is (${total} bytes) because of: ${sizes.messages} message(s) to place (${sizes.place} bytes, each whole to ${PLACE_CLIP} characters), points touched (${sizes.points}), open asks (${sizes.asks}), decisions made (${sizes.decisions}), thread turns since (${sizes.turns}). Every section but the messages shares ${CHANGES_SECTIONS_MAX_BYTES} bytes; nothing is cut without being named.`,
    );
  }
  return { text: parts.join('\n\n'), threads: threads.map((t) => t.conversation) };
}

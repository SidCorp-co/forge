// Which masters of a voiced room a member message is owed to (ISS-1885, REQ-128). A binding may cover
// several projects (one room, three projects); waking every master for every message let the wrong one
// answer a thread that belonged to another (sidcorp-mail's master told a member to take sid-desk's
// ISS-45 to another room). One choice, shared by the live path (`inbound.ts`) and the conversion backlog
// (`master-voice-backlog.ts`), following the master guide's order: the thread's project (the project of
// the master who already posted there), then the project the message names (its slug or name, or an
// issue key that is one project's alone), else the room's home project, which is then asked to decide
// whose it is. A binding of one project reaches that project's master, as before.
//
// The choice is made once per message for the chat room, not once per binding record: a room bound by
// several projects has one record each, and each used to decide alone from its own posts (the 16:25Z
// sid-email defect, round 3). Every record of the room reads every record's master posts and the union
// of their projects, so they all reach the same decision; the master chosen is owed the message on the
// one record that covers it, and the others keep it marked `notYours`.

import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memoizedRead } from '../db/read-memo.js';
import { issues } from '../db/schema-issues.js';
import { projects } from '../db/schema-projects.js';
import { supportActions } from '../db/schema-support.js';
import { orgSiblingProjects } from '../projects/index.js';
import { mastersOfVoicedRoom, masterVoiceOf } from './master-voice.js';
import { type RoomRow, roomsOnRid } from './store.js';
import { projectSlugsOfRecordedThreads } from './thread.js';

/**
 * The projects of `room`'s recorded threads (`operations.threads`), by thread id: a project's own thread
 * is its own whether or not `masterVoice.projects` lists it (FB-1805).
 */
async function recordedOwnersOf(room: RoomRow): Promise<Map<string, string[]>> {
  const slugs = await projectSlugsOfRecordedThreads(room);
  if (slugs.size === 0) return new Map();
  const siblings = await orgSiblingProjects(room.projectId);
  const idOf = (slug: string) => siblings.find((p) => p.slug === slug)?.id;
  return new Map(
    [...slugs].map(([thread, of]) => [thread, of.flatMap((slug) => idOf(slug) ?? [])]),
  );
}

/**
 * How the masters of a message were chosen; carried on the row as `output.voiced.basis`. `reconstructed` is
 * a block a migration restored after the sweep stripped it (ISS-2207, migration 0804): its projects are
 * the ones the sweep woke, the choice itself is lost.
 */
export type VoicedBasis = 'only' | 'thread' | 'named' | 'clarifier' | 'placed' | 'reconstructed';

export interface VoicedReach {
  projects: string[];
  basis: VoicedBasis;
  /**
   * True where the choice was made for the message and this room record's projects are not among those
   * chosen: another record of the same chat room carries the wait. Kept as context, owed to nobody here.
   */
  notYours?: true;
}

const KEY_RE = /\b([A-Za-z][A-Za-z0-9]{0,9})-(\d{1,6})\b/g;
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface KeyCandidate {
  id: string;
  slug: string;
  name: string;
  issuePrefix: string | null;
}

/**
 * The project, among `candidates`, a bare issue key names, or null where it names none: a prefix only one
 * candidate uses names that one; a prefix several share names the project that alone holds that number,
 * and a number two of them hold names nothing. One rule for the reach choice and the context door.
 */
export async function projectOfKey(
  candidates: readonly KeyCandidate[],
  prefix: string,
  seq: number,
): Promise<string | null> {
  const withPrefix = candidates.filter(
    (p) => (p.issuePrefix ?? 'ISS').toLowerCase() === prefix.toLowerCase(),
  );
  if (withPrefix.length === 0) return null;
  if (withPrefix.length === 1) return (withPrefix[0] as KeyCandidate).id;
  const held = await db
    .select({ projectId: issues.projectId })
    .from(issues)
    .where(
      and(
        inArray(
          issues.projectId,
          withPrefix.map((p) => p.id),
        ),
        eq(issues.issSeq, seq),
      ),
    );
  const owners = new Set(held.map((h) => h.projectId));
  return owners.size === 1 ? ([...owners][0] as string) : null;
}

/** Every project a chat room's records reach: the projects of its records and every project its voiced bindings name. */
export function candidatesOfChatRoom(
  room: Pick<RoomRow, 'rid' | 'projectId'>,
): Promise<KeyCandidate[]> {
  return memoizedRead(`candidatesOfChatRoom:${room.rid}:${room.projectId}`, () =>
    readCandidatesOfChatRoom(room),
  );
}

async function readCandidatesOfChatRoom(
  room: Pick<RoomRow, 'rid' | 'projectId'>,
): Promise<KeyCandidate[]> {
  const ids = new Set<string>([room.projectId]);
  for (const r of await roomsOnRid(room.rid)) {
    ids.add(r.projectId);
    const voice = await masterVoiceOf(r);
    if (!voice) continue;
    for (const id of await mastersOfVoicedRoom(r, voice)) ids.add(id);
    for (const owners of (await recordedOwnersOf(r)).values()) for (const id of owners) ids.add(id);
  }
  return db
    .select({
      id: projects.id,
      slug: projects.slug,
      name: projects.name,
      issuePrefix: projects.issuePrefix,
    })
    .from(projects)
    .where(inArray(projects.id, [...ids]));
}

/** The projects, among `candidates`, a text names (slug, name, or an issue key only one holds), first named first. */
async function namedIn(text: string, candidates: readonly KeyCandidate[]): Promise<Set<string>> {
  const found = new Map<string, number>();
  const name = (id: string, at: number) => found.set(id, Math.min(at, found.get(id) ?? at));
  for (const p of candidates) {
    for (const word of [p.slug, p.name]) {
      if (!word) continue;
      const at = text.search(
        new RegExp(`(?<![\\p{L}\\p{N}])${escaped(word)}(?![\\p{L}\\p{N}])`, 'iu'),
      );
      if (at >= 0) name(p.id, at);
    }
  }
  for (const key of text.matchAll(KEY_RE)) {
    const owner = await projectOfKey(candidates, key[1] as string, Number(key[2]));
    if (owner) name(owner, key.index);
  }
  return new Set([...found].sort((a, b) => a[1] - b[1]).map(([id]) => id));
}

/** The voiced records of one chat room, oldest first, with the projects each reaches. */
interface VoicedGroup {
  rooms: { room: RoomRow; candidates: string[] }[];
  candidates: string[];
  /** Each recorded thread's projects: the thread's own project first, before any a post only names. */
  recorded: Map<string, string[]>;
}

/** Every voiced record of `room`'s chat room (itself included), or null where `room` is not voiced. */
async function voicedGroupOf(room: RoomRow): Promise<VoicedGroup | null> {
  const rooms: VoicedGroup['rooms'] = [];
  const recorded = new Map<string, string[]>();
  for (const r of await roomsOnRid(room.rid)) {
    const voice = await masterVoiceOf(r);
    if (!voice) continue;
    const own = await recordedOwnersOf(r);
    for (const [thread, owners] of own)
      recorded.set(thread, [...new Set([...(recorded.get(thread) ?? []), ...owners])]);
    const named = await mastersOfVoicedRoom(r, voice);
    rooms.push({ room: r, candidates: [...new Set([...named, ...[...own.values()].flat()])] });
  }
  if (!rooms.some((r) => r.room.id === room.id)) return null;
  return { rooms, candidates: [...new Set(rooms.flatMap((r) => r.candidates))], recorded };
}

/** The shape of a master post that gives the thread away instead of taking it. */
export const HANDOFF =
  /\b(?:not (?:mine|ours|my project|our project)|nothing to do here|not for (?:me|us)|hand(?:ing)?\s+(?:it\s+)?(?:off|over) to|belongs to (?:another|a different)|không phải (?:của|việc của) (?:em|mình|tôi|project này|dự án này)|không thuộc (?:về )?(?:em|mình|dự án này)|chuyển (?:cho|sang) (?:master|dự án|project))/iu; // i18n-allow: Vietnamese handoff phrasings

/**
 * The projects a master post NAMES, read loosely for the thread's owner: a slug or name with spaces, hyphens
 * and case ignored ("SidDesk", "Sid Desk" and `sid-desk` are one), or an issue key that resolves to one project
 * (`projectOfKey`). Limit: a project spoken of by a nickname that is neither its slug nor its name names no one.
 */
async function projectsNamedBy(
  text: string,
  candidates: readonly KeyCandidate[],
): Promise<Set<string>> {
  const compact = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const flat = compact(text);
  const found = await namedIn(text, candidates);
  for (const p of candidates)
    for (const word of [p.slug, p.name]) {
      const w = compact(word ?? '');
      if (w.length >= 4 && flat.includes(w)) found.add(p.id);
    }
  return found;
}

/**
 * The thread's project: the project that owns the thread, read from what the master posts in it NAME, on any
 * of `rooms` (records of one chat room) before `before`, newest first. A post that names another project
 * (by slug, name, or an issue key that is one project's alone) and not its own project gives the thread to
 * that project; a post that names its own project and another is a hand-over (a split, "not ours") and decides
 * nothing; a post that names no project is its poster's (a post `for` another project names that project).
 * Null where no post decides. One reading for the reach choice and the context door. Limit: it reads names
 * and keys, not meaning; the closed `HANDOFF` phrase list stays only as a second way to skip a post.
 */
export async function threadProjectOf(
  rooms: readonly Pick<RoomRow, 'id' | 'projectId' | 'rid'>[],
  thread: string,
  before: Date = new Date(),
): Promise<string | null> {
  const posts = await db
    .select({
      roomId: supportActions.roomId,
      forProject: sql<string | null>`${supportActions.input}->>'for'`,
      text: sql<string | null>`${supportActions.input}->>'text'`,
    })
    .from(supportActions)
    .where(
      and(
        inArray(
          supportActions.roomId,
          rooms.map((r) => r.id),
        ),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'routed'),
        eq(supportActions.tool, 'master_post'),
        sql`${supportActions.input}->>'report' IS NULL`,
        lt(supportActions.createdAt, before),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(20);
  const first = rooms[0];
  if (!first || posts.length === 0) return null;
  const candidates = await candidatesOfChatRoom(first);
  for (const post of posts) {
    const text = post.text ?? '';
    const poster = post.forProject ?? rooms.find((r) => r.id === post.roomId)?.projectId ?? null;
    if (!poster || HANDOFF.test(text)) continue;
    const named = await projectsNamedBy(text, candidates);
    const others = [...named].filter((id) => id !== poster);
    if (others.length === 0) return poster;
    if (named.has(poster)) continue; // names itself and another: a hand-over, not an ownership
    if (others.length === 1) return others[0] as string;
  }
  return null;
}

/** The projects of a chat room's voiced records that a message of `thread` is owed to, whichever record asks. */
async function chooseReach(
  group: VoicedGroup,
  message: { thread: string; text: string; before: Date },
): Promise<VoicedReach> {
  const { candidates } = group;
  if (candidates.length <= 1) return { projects: [...candidates], basis: 'only' };
  const own = (group.recorded.get(message.thread) ?? []).filter((p) => candidates.includes(p));
  if (own.length > 0) return { projects: own, basis: 'thread' };
  const home = (group.rooms[0] as VoicedGroup['rooms'][number]).room.projectId;
  const roomIds = group.rooms.map((r) => r.room.id);
  const poster = await threadProjectOf(
    group.rooms.map((r) => r.room),
    message.thread,
    message.before,
  );
  if (poster && candidates.includes(poster)) return { projects: [poster], basis: 'thread' };

  const siblings = (await orgSiblingProjects(home)).filter((p) => candidates.includes(p.id));
  const earlier = await db
    .select({ text: sql<string>`${supportActions.input}->>'text'` })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, roomIds),
        eq(supportActions.thread, message.thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        lt(supportActions.createdAt, message.before),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(20);
  for (const text of [message.text, ...earlier.map((e) => e.text ?? '')]) {
    const [first] = await namedIn(text, siblings);
    if (first) return { projects: [first], basis: 'named' };
  }
  return { projects: [home], basis: 'clarifier' };
}

export async function voicedBlockOf(
  room: RoomRow,
  message: { thread: string; text: string; before: Date },
): Promise<VoicedReach | null> {
  const group = await voicedGroupOf(room);
  if (!group) return null;
  const reach = await chooseReach(group, message);
  const ownerOf = (project: string) =>
    (
      group.rooms.find((r) => r.room.projectId === project && r.candidates.includes(project)) ??
      group.rooms.find((r) => r.candidates.includes(project))
    )?.room.id;
  const mine = reach.projects.filter((p) => ownerOf(p) === room.id);
  if (mine.length === 0) return { projects: [], basis: reach.basis, notYours: true };
  return { projects: mine, basis: reach.basis };
}

export async function placedVoicedBlockOf(
  room: RoomRow,
  placedOn: readonly string[],
): Promise<VoicedReach | null> {
  const group = await voicedGroupOf(room);
  if (!group) return null;
  const ownerOf = (project: string) =>
    (
      group.rooms.find((r) => r.room.projectId === project && r.candidates.includes(project)) ??
      group.rooms.find((r) => r.candidates.includes(project))
    )?.room.id;
  const mine = [...new Set(placedOn)].filter(
    (p) => group.candidates.includes(p) && ownerOf(p) === room.id,
  );
  return mine.length > 0 ? { projects: mine, basis: 'placed' } : null;
}

/**
 * The projects a message of `thread` is owed to, chosen for the whole chat room and not for `room`'s
 * record alone (`voicedBlockOf` narrows it to the record that carries it): where `room`'s record is not the
 * one that carries the choice, `voicedBlockOf` names no project, and a caller that fell back to `room`'s own
 * project owed one note to every record's master (ISS-1965). Null where `room` is not voiced.
 */
export async function chosenReachOf(
  room: RoomRow,
  message: { thread: string; text: string; before: Date },
): Promise<VoicedReach | null> {
  const group = await voicedGroupOf(room);
  return group ? chooseReach(group, message) : null;
}

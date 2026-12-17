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
import { issues } from '../db/schema-issues.js';
import { supportActions } from '../db/schema-support.js';
import { orgSiblingProjects } from '../projects/index.js';
import { mastersOfVoicedRoom, masterVoiceOf } from './master-voice.js';
import { type RoomRow, roomsOnRid } from './store.js';

/** How the masters of a message were chosen; carried on the row as `output.voiced.basis`. */
export type VoicedBasis = 'only' | 'thread' | 'named' | 'clarifier';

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

/** The projects, among `candidates`, a text names: by slug, by name, or by an issue key only one of them holds. */
async function namedIn(
  text: string,
  candidates: { id: string; slug: string; name: string; issuePrefix: string | null }[],
): Promise<Set<string>> {
  const found = new Set<string>();
  for (const p of candidates) {
    for (const word of [p.slug, p.name]) {
      if (
        word &&
        new RegExp(`(^|[^\\p{L}\\p{N}])${escaped(word)}($|[^\\p{L}\\p{N}])`, 'iu').test(text)
      )
        found.add(p.id);
    }
  }
  for (const [, prefix, seq] of text.matchAll(KEY_RE)) {
    const withPrefix = candidates.filter(
      (p) => (p.issuePrefix ?? 'ISS').toLowerCase() === prefix?.toLowerCase(),
    );
    if (withPrefix.length === 0) continue;
    if (withPrefix.length === 1) {
      found.add((withPrefix[0] as { id: string }).id);
      continue;
    }
    // a prefix several projects share: the key names a project only where one of them holds that number
    const held = await db
      .select({ projectId: issues.projectId })
      .from(issues)
      .where(
        and(
          inArray(
            issues.projectId,
            withPrefix.map((p) => p.id),
          ),
          eq(issues.issSeq, Number(seq)),
        ),
      );
    const owners = new Set(held.map((h) => h.projectId));
    if (owners.size === 1) found.add([...owners][0] as string);
  }
  return found;
}

/** The voiced records of one chat room, oldest first, with the projects each reaches. */
interface VoicedGroup {
  rooms: { room: RoomRow; candidates: string[] }[];
  candidates: string[];
}

/** Every voiced record of `room`'s chat room (itself included), or null where `room` is not voiced. */
async function voicedGroupOf(room: RoomRow): Promise<VoicedGroup | null> {
  const rooms: VoicedGroup['rooms'] = [];
  for (const r of await roomsOnRid(room.rid)) {
    const voice = await masterVoiceOf(r);
    if (voice) rooms.push({ room: r, candidates: await mastersOfVoicedRoom(r, voice) });
  }
  if (!rooms.some((r) => r.room.id === room.id)) return null;
  return { rooms, candidates: [...new Set(rooms.flatMap((r) => r.candidates))] };
}

/** The projects of a chat room's voiced records that a message of `thread` is owed to, whichever record asks. */
async function chooseReach(
  group: VoicedGroup,
  message: { thread: string; text: string; before: Date },
): Promise<VoicedReach> {
  const { candidates } = group;
  if (candidates.length <= 1) return { projects: [...candidates], basis: 'only' };
  const home = (group.rooms[0] as VoicedGroup['rooms'][number]).room.projectId;
  const roomIds = group.rooms.map((r) => r.room.id);
  // the thread's project: the project of the master who posted last in it, on any record of the room
  // (a post `for` another project names that project; one without names the record's home)
  const [post] = await db
    .select({
      roomId: supportActions.roomId,
      forProject: sql<string | null>`${supportActions.input}->>'for'`,
    })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, roomIds),
        eq(supportActions.thread, message.thread),
        eq(supportActions.kind, 'routed'),
        eq(supportActions.tool, 'master_post'),
        sql`${supportActions.input}->>'report' IS NULL`,
        lt(supportActions.createdAt, message.before),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  const poster = post
    ? (post.forProject ??
      group.rooms.find((r) => r.room.id === post.roomId)?.room.projectId ??
      home)
    : null;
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
    const named = await namedIn(text, siblings);
    if (named.size > 0) return { projects: [...named], basis: 'named' };
  }
  return { projects: [home], basis: 'clarifier' };
}

/**
 * What `room`'s record of a member message carries as `output.voiced`: the choice made for the chat room,
 * as this record holds it. A project is owed on the one record of its own, else the first record that
 * covers it; every other record carries the message with no projects, marked `notYours`. Null where
 * `room` is not voiced. `before` bounds what counts as earlier in the thread.
 */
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

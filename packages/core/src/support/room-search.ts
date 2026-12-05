// A room agent reads and searches the rest of its own project (ISS-1607): the project's other bound
// rooms and its cases, not only the thread it is in. A cold start hands it a few threads of a few
// lines; this is where it finds what a sibling room or a case already holds before it asks a person
// to say it again. The reach is the project's, never the organization's (`ops-scope.ts` reaches every
// sibling project for knowledge; a room's or a case's words are the project's own): another project
// is refused by name, the owner's operations rooms are not read here (the technical thread a users'
// agent is party to has its own rule, `technical-thread-room.ts`), and every excerpt is scrubbed.

import { type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { namedProject } from './ops-scope.js';
import { no, type Outcome } from './outcome.js';
import { titleWords } from './room-read-words.js';
import type { SearchHit } from './search.js';
import { type RoomRow, roomsOfProject } from './store.js';
import { scrubbedForRoom } from './thread.js';

const HITS = 10;
const EXCERPT = 400;
const MAX_WORDS = 6;

/** The project's bound rooms this room may read: its own, and every users' or agent group of the project. */
export async function readableRoomsOf(room: RoomRow): Promise<RoomRow[]> {
  return (await roomsOfProject(room.projectId)).filter(
    (r) => r.id === room.id || r.kind !== 'operations',
  );
}

/** The project's bound room on group `rid` that `room` may read, or a refusal naming what is readable. */
export async function readableRoomOnRid(room: RoomRow, rid: string): Promise<Outcome<RoomRow>> {
  const rooms = await readableRoomsOf(room);
  const found = rooms.find((r) => r.rid === rid);
  if (found) return { ok: true, value: found };
  return no(
    'OPS_OUT_OF_SCOPE',
    '/room',
    `${rid} is no group bound to this project that you read: your own project's groups are ${rooms.map((r) => r.rid).join(', ')}; another project's group, and the operations room, are not read here`,
  );
}

/** `%word%` patterns of the query's words, `%` and `_` escaped so a word is never a wildcard. */
const patternsOf = (query: string): string[] =>
  [
    ...new Set(
      query
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 2),
    ),
  ]
    .slice(0, MAX_WORDS)
    .map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`);

const anyOf = (column: SQL, patterns: string[]): SQL =>
  sql`${column} ILIKE ANY (ARRAY[${sql.join(
    patterns.map((p) => sql`${p}`),
    sql`, `,
  )}]::text[])`;

/**
 * A search of the project's bound rooms' messages (`in: 'rooms'`) or of its cases (`in: 'cases'`), the
 * newest hits first. A room hit's `cite` names the group and the thread (read it with
 * `thread { thread, room }`); a case hit's, the case (`case_read { case }`).
 */
export async function searchProjectRecords(
  room: RoomRow,
  where: 'rooms' | 'cases',
  query: string,
  project?: string,
): Promise<Outcome<SearchHit[]>> {
  const named = await namedProject(room, project);
  if (!named.ok) return named;
  if (named.value.id !== room.projectId) {
    return no(
      'OPS_OUT_OF_SCOPE',
      '/project',
      `${where} are searched in your own project only: ${named.value.slug} is another project, whose ${where} are not yours to read; ask it in a case (support.case_say)`,
    );
  }
  const patterns = patternsOf(query);
  const hits = where === 'rooms' ? await roomHits(room, patterns) : await caseHits(room, patterns);
  return {
    ok: true,
    value: await Promise.all(
      hits.map(async (h) => ({ ...h, excerpt: await scrubbedForRoom(room, h.excerpt) })),
    ),
  };
}

async function roomHits(room: RoomRow, patterns: string[]): Promise<SearchHit[]> {
  const ids = (await readableRoomsOf(room)).map((r) => sql`${r.id}::uuid`);
  if (ids.length === 0 || patterns.length === 0) return [];
  const found = (await db.execute(sql`
    SELECT r.rid, t.thread, m.role, m.author_label, m.content, m.created_at
      FROM (SELECT DISTINCT ON (room_id, thread) room_id, thread, conversation_id
              FROM support_actions
             WHERE room_id IN (${sql.join(ids, sql`, `)}) AND conversation_id IS NOT NULL
             ORDER BY room_id, thread, created_at ASC) t
      JOIN support_rooms r ON r.id = t.room_id
      JOIN conversation_messages m ON m.conversation_id = t.conversation_id
     WHERE ${anyOf(sql`m.content`, patterns)}
     ORDER BY m.created_at DESC
     LIMIT ${HITS}
  `)) as unknown as {
    rid: string;
    thread: string;
    role: string;
    author_label: string | null;
    content: string;
    created_at: Date | string;
  }[];
  return found.map((f) => ({
    cite: `room:${f.rid} thread:${f.thread}`,
    title: `${f.role === 'user' ? (f.author_label ?? 'a member') : f.role}, ${new Date(f.created_at).toISOString()}`,
    excerpt: f.content.slice(0, EXCERPT),
  }));
}

async function caseHits(room: RoomRow, patterns: string[]): Promise<SearchHit[]> {
  if (patterns.length === 0) return [];
  const found = (await db.execute(sql`
    SELECT c.id, c.title, c.state, c.outcome,
           (SELECT m.body FROM case_messages m
             WHERE m.case_id = c.id AND ${anyOf(sql`m.body`, patterns)}
             ORDER BY m.seq DESC LIMIT 1) AS body
      FROM cases c
     WHERE c.project_id = ${room.projectId}::uuid
       AND (${anyOf(sql`c.title`, patterns)}
            OR EXISTS (SELECT 1 FROM case_messages m
                        WHERE m.case_id = c.id AND ${anyOf(sql`m.body`, patterns)}))
     ORDER BY c.updated_at DESC
     LIMIT ${HITS}
  `)) as unknown as {
    id: string;
    title: string;
    state: string;
    outcome: string | null;
    body: string | null;
  }[];
  return found.map((f) => ({
    cite: `case:${f.id}`,
    title: `${titleWords(f.title, 'case')} (${f.state})`,
    excerpt: (f.body ?? f.outcome ?? titleWords(f.title, 'case')).slice(0, EXCERPT),
  }));
}

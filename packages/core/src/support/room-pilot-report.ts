// The room-session pilot's comparison (ISS-1679, REQ-121 BC-7), a read and no gate: room-session rooms
// against old-Babo rooms on four figures, computed from the recorded messages of a window and handed on
// in the daily review's line. The correction signal is decided here, in one place:
//   - reply time: minutes from a member's message to the first session reply in its thread;
//   - wrong-place replies: a reply into a thread no member wrote in;
//   - guesses later corrected: a member message in a thread, after a reply and inside a day of it,
//     carrying a correction marker (no, wrong, not right, actually, and the Vietnamese equivalents);
//   - owner corrections: those corrections made in an operations room, the owner's own channel.
// Core reads and counts; nothing here blocks a reply or writes.

import { and, asc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { replyMetricsLineOf } from './reply-metrics.js';
import { roomSessionOf } from './room-session-config.js';

export interface PilotRow {
  room: string;
  /** `session` where the room's binding carries a `roomSession`, else `babo`. */
  voice: 'session' | 'babo';
  roomKind: string;
  thread: string;
  actor: 'member' | 'session';
  at: Date;
  text: string;
}

export interface PilotFigures {
  voice: 'session' | 'babo';
  rooms: number;
  messages: number;
  medianReplyMinutes: number | null;
  wrongPlaceReplies: number;
  guessesCorrected: number;
  ownerCorrections: number;
}

const CORRECTION =
  /(?:^|[^\p{L}])(?:no,|wrong|not right|incorrect|actually|that's not|sai rồi|không phải|nhầm)(?:$|[^\p{L}])/iu; // i18n-allow: the Vietnamese correction markers counted
const DAY_MS = 24 * 60 * 60_000;

export const isCorrection = (text: string): boolean => CORRECTION.test(text);

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)] ?? null;
};

export function pilotFigures(rows: readonly PilotRow[]): PilotFigures[] {
  const out: PilotFigures[] = [];
  for (const voice of ['session', 'babo'] as const) {
    const mine = rows
      .filter((r) => r.voice === voice)
      .sort((a, b) => a.at.getTime() - b.at.getTime());
    const threads = new Map<string, PilotRow[]>();
    for (const r of mine) {
      const k = `${r.room}\u0000${r.thread}`;
      threads.set(k, [...(threads.get(k) ?? []), r]);
    }
    const waits: number[] = [];
    let wrong = 0;
    let corrected = 0;
    let owner = 0;
    for (const t of threads.values()) {
      const members = t.filter((r) => r.actor === 'member');
      const replies = t.filter((r) => r.actor === 'session');
      const firstMember = members[0];
      const firstReply = replies.find((r) => !firstMember || r.at >= firstMember.at);
      if (firstMember && firstReply)
        waits.push((firstReply.at.getTime() - firstMember.at.getTime()) / 60_000);
      if (!firstMember) wrong += replies.length;
      for (const m of members) {
        const before = replies.filter(
          (r) => r.at < m.at && m.at.getTime() - r.at.getTime() <= DAY_MS,
        );
        if (before.length > 0 && isCorrection(m.text)) {
          corrected += 1;
          if (m.roomKind === 'operations') owner += 1;
        }
      }
    }
    out.push({
      voice,
      rooms: new Set(mine.map((r) => r.room)).size,
      messages: mine.filter((r) => r.actor === 'member').length,
      medianReplyMinutes: (() => {
        const m = median(waits);
        return m === null ? null : Math.round(m * 10) / 10;
      })(),
      wrongPlaceReplies: wrong,
      guessesCorrected: corrected,
      ownerCorrections: owner,
    });
  }
  return out;
}

/** The pilot's sentence for the daily review, or '' while no room runs a room session. */
export function pilotLine(figures: readonly PilotFigures[]): string {
  const session = figures.find((f) => f.voice === 'session');
  if (!session || session.rooms === 0) return '';
  const part = (f: PilotFigures) =>
    `${f.rooms} room(s), ${f.messages} messages, reply ${f.medianReplyMinutes ?? 'n/a'} min median, ${f.wrongPlaceReplies} wrong-place, ${f.guessesCorrected} corrected, ${f.ownerCorrections} owner corrections`;
  return `; room-session pilot: session rooms ${part(session)}; old-Babo rooms ${part(figures.find((f) => f.voice === 'babo') ?? { ...session, rooms: 0, messages: 0, medianReplyMinutes: null, wrongPlaceReplies: 0, guessesCorrected: 0, ownerCorrections: 0 })}`;
}

export async function readPilotRows(
  projectId: string,
  since: Date,
  until: Date,
): Promise<PilotRow[]> {
  const rows = await db
    .select({
      room: supportRooms.rid,
      roomId: supportRooms.id,
      bindingId: supportRooms.bindingId,
      roomKind: supportRooms.kind,
      thread: supportActions.thread,
      actor: supportActions.actorKind,
      kind: supportActions.kind,
      at: supportActions.createdAt,
      text: sql<string>`coalesce(${supportActions.input}->>'text', '')`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.projectId, projectId),
        inArray(supportActions.kind, ['message_in', 'reply']),
        gte(supportActions.createdAt, since),
        lt(supportActions.createdAt, until),
        sql`NOT (${supportActions.kind} = 'message_in' AND (${supportActions.input}->>'context') = 'true')`,
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  const voice = new Map<string, 'session' | 'babo'>();
  for (const r of rows) {
    if (!voice.has(r.roomId)) {
      voice.set(r.roomId, (await roomSessionOf({ bindingId: r.bindingId })) ? 'session' : 'babo');
    }
  }
  return rows
    .filter(
      (r) =>
        (r.actor === 'member' && r.kind === 'message_in') ||
        (r.actor === 'session' && r.kind === 'reply'),
    )
    .map((r) => ({
      room: r.room,
      voice: voice.get(r.roomId) ?? 'babo',
      roomKind: r.roomKind,
      thread: r.thread,
      actor: r.actor as 'member' | 'session',
      at: r.at,
      text: r.text,
    }));
}

/** The daily review's line: the reply metrics, then the pilot's comparison where a room session runs. */
export async function reviewLineOf(projectId: string, since: Date, until: Date): Promise<string> {
  return (
    (await replyMetricsLineOf(projectId, since, until)) +
    pilotLine(pilotFigures(await readPilotRows(projectId, since, until)))
  );
}

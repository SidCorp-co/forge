// A fact core carried to a master that nobody answered within a week is put to the owner, never dropped
// (ISS-1965, REQ-128 BC-11). Carried notes had no age limit, so a check's finding or a followed item's
// result weeks old stayed on every master's owed line and woke it again each pass. Past the bound
// (`master-voice-owed.ts:CARRIED_NOTE_BOUND_MS`) the master is owed it no more, and each project's
// stale notes are handed ONCE, as one digest of facts, to the agent of the project's technical thread by
// the same hand-over a wait on the owner takes (`owner-wait-surface.ts`): a core `message_in` there,
// delivered at once. Core posts nothing and writes no word to the owner: the agent puts it to him in its
// own words, or settles it where his messages already answer it. Each note carries `output.escalated`
// where it was handed; a project whose technical channel cannot take it keeps its notes owed, and the
// next boot looks again, so no note leaves the list unannounced.

import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { recordCaseEvent } from './case-events.js';
import { deliverWaiting } from './dispatch.js';
import { escalateUnansweredAsks } from './master-voice-asked.js';
import {
  asksNothing,
  CARRIED_NOTE_BOUND_MS,
  ofResolvedCase,
  ofSettledQuestion,
} from './master-voice-owed.js';
import { roomIsBound } from './rooms.js';
import { roomsOnRid } from './store.js';
import { sharedThreadOf } from './technical-channel.js';
import { roomAuth, threadConversationOf } from './thread.js';
import { closesCarriedNote } from './thread-answer.js';

/** The tool the digest handed to the technical thread is recorded under. */
export const STALE_NOTES_TOOL = 'stale_notes_escalation';

const SHOWN = 12;
const WORDS = 200;
const clipped = (t: string) => (t.length > WORDS ? `${t.slice(0, WORDS - 1).trimEnd()}…` : t);
const DAY = 24 * 60 * 60_000;

interface StaleNote {
  id: string;
  projectId: string;
  rid: string;
  thread: string;
  note: string;
  createdAt: Date;
}

/** The facts the technical thread's agent is handed for the notes of one project that outlived the bound. */
export function staleNotesNote(notes: readonly StaleNote[], now: Date): string {
  const lines = notes
    .slice(0, SHOWN)
    .map(
      (n) =>
        `- ${Math.floor((now.getTime() - n.createdAt.getTime()) / DAY)} days old, room ${n.rid}, thread ${n.thread}: ${clipped(n.note)}`,
    );
  const more = notes.length > SHOWN ? [`- and ${notes.length - SHOWN} more of the same kind`] : [];
  return [
    `${notes.length} fact(s) Forge recorded for this thread waited more than ${Math.round(CARRIED_NOTE_BOUND_MS / DAY)} days on this project's master with no answer in their thread, and are no longer on its owed list.`,
    ...lines,
    ...more,
    'Tell the owner in this thread yourself, once, in your own words and the language he writes: what was left unanswered and for whom, and ask whether anyone still needs it. Where a message of his in this thread already settles one, settle it with the act that fits instead of asking.',
  ].join('\n');
}

/** Core notes a master was owed (carried) or would be, past the bound, that nothing closed and nobody escalated. */
async function staleNotes(now: Date): Promise<StaleNote[]> {
  const rows = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      voicedTo: sql<string | null>`${supportActions.output}->'voiced'->'projects'->>0`,
      recordOf: supportRooms.projectId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      note: sql<string>`${supportActions.input}->>'note'`,
      createdAt: supportActions.createdAt,
      voiced: sql<boolean>`${supportActions.output}->'voiced' IS NOT NULL`,
      notYours: sql<boolean>`COALESCE((${supportActions.output}->'voiced'->>'notYours')::boolean, false)`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
        sql`${supportActions.input}->>'note' IS NOT NULL`,
        sql`${supportActions.output}->'escalated' IS NULL`,
        // a note that never reached a master (no block) is a room session's own while that room is not voiced
        sql`${supportActions.output}->'voiced' IS NOT NULL`,
        lt(supportActions.createdAt, new Date(now.getTime() - CARRIED_NOTE_BOUND_MS)),
        // the record it cites is read first: a question answered or on a closed issue, or a resolved case, is no wait (ISS-2288)
        sql`NOT ${asksNothing}`,
        sql`NOT ${ofResolvedCase}`,
        sql`NOT ${ofSettledQuestion}`,
      ),
    );
  const binders = new Map<string, Promise<string[]>>();
  const bindersOf = (rid: string) => {
    let held = binders.get(rid);
    if (!held) {
      held = boundProjectsOn(rid);
      binders.set(rid, held);
    }
    return held;
  };
  const open: StaleNote[] = [];
  for (const r of rows) {
    if (r.notYours) continue;
    const bound = await bindersOf(r.rid);
    const projectId = [r.voicedTo, r.recordOf].find((p) => p && bound.includes(p)) ?? bound[0];
    if (!projectId) {
      logger.warn(
        { note: r.id, rid: r.rid },
        'support: a stale carried note is of a room no binding names; it is told to nobody and stays owed',
      );
      continue;
    }
    const [closed] = await db
      .select({ id: supportActions.id })
      .from(supportActions)
      .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
      .where(
        and(
          eq(supportRooms.rid, r.rid),
          eq(supportActions.thread, r.thread),
          sql`${supportActions.createdAt} > ${r.createdAt.toISOString()}::timestamptz`,
          closesCarriedNote,
        ),
      )
      .limit(1);
    if (!closed) open.push({ ...r, projectId });
  }
  return open;
}

/** The projects whose active binding names the chat room: the only ones its stale notes are told to. */
async function boundProjectsOn(rid: string): Promise<string[]> {
  const out = new Set<string>();
  for (const room of await roomsOnRid(rid)) if (await roomIsBound(room)) out.add(room.projectId);
  return [...out];
}

/**
 * Hands each project's stale carried notes to the agent of its technical thread, once, and marks each
 * note `escalated` where it was handed. Idempotent: a marked note is not selected again, and the
 * digest's id names the notes it holds. Answers the ids escalated.
 */
export async function escalateStaleNotes(now: Date = new Date()): Promise<string[]> {
  const byProject = new Map<string, StaleNote[]>();
  for (const n of await staleNotes(now))
    byProject.set(n.projectId, [...(byProject.get(n.projectId) ?? []), n]);
  const escalated: string[] = [];
  for (const [projectId, notes] of byProject) {
    try {
      const to = await sharedThreadOf(projectId, '/staleNotes');
      if (!to.ok || to.value.kind !== 'thread') {
        logger.warn(
          { projectId, notes: notes.length },
          'support: stale carried notes have no technical thread to be put to the owner in; they stay owed',
        );
        continue;
      }
      const { room, thread } = to.value;
      const conversation = await threadConversationOf(
        room,
        (await roomAuth(room)).namespace,
        thread,
      );
      const ids = notes.map((n) => n.id).sort();
      const row = await recordCaseEvent({
        roomId: room.id,
        projectId: room.projectId,
        conversationId: conversation.id,
        thread,
        kind: 'message_in',
        actorKind: 'core',
        tool: STALE_NOTES_TOOL,
        input: {
          note: staleNotesNote(notes, now),
          notes: ids,
          ...(room.projectId === projectId ? {} : { for: projectId }),
        },
        externalId: `stale-notes:${projectId}:${ids.join(',')}`,
      });
      // a digest recorded by an earlier, interrupted pass holds the same notes: they are marked either way
      await db
        .update(supportActions)
        .set({
          output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || ${JSON.stringify({
            escalated: { at: now.toISOString(), to: 'owner', boundMs: CARRIED_NOTE_BOUND_MS },
          })}::jsonb`,
        })
        .where(inArray(supportActions.id, ids));
      escalated.push(...ids);
      if (row) await deliverWaiting(room.id);
    } catch (err) {
      logger.error({ err, projectId }, 'support: stale carried notes were not put to the owner');
    }
  }
  return escalated;
}

let lastSweep = 0;

/** The sweep the scheduled-checks timer runs: `escalateStaleNotes`, looking at most every ten minutes. */
export async function sweepStaleNotes(): Promise<string[]> {
  const at = Date.now();
  if (at - lastSweep < 10 * 60_000) return [];
  lastSweep = at;
  const now = new Date(at);
  return [...(await escalateStaleNotes(now)), ...(await escalateUnansweredAsks(now))];
}

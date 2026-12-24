// What a project's master has heard in the rooms it voices and not yet answered (ISS-1885, REQ-128): each
// member message core chose it for (`output.voiced.projects` on the message's own row, written with the
// message) whose thread has no answer since. A backlog read, not an ownership record: a message is owed to the master
// of the project it belongs to (`master-voice-reach.ts`), or to the room's clarifier where none shows. One definition of
// "answered" with the rest of support (`thread-answer.ts`), so a report's post answers nobody here
// either. Core composes no answer: it lists what waits.

import { and, asc, eq, gt, inArray, or, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema-projects.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { personsReading } from './master-voice-person.js';
import type { VoicedBasis } from './master-voice-reach.js';
import { placedAsExchange } from './placed-exchange.js';
import { NOT_IN_RECEIVER } from './receiver-state.js';
import { heldRoomsOfProject } from './rooms.js';
import { projectThreadOfRoom } from './thread.js';
import {
  answersOfRow,
  answersThread,
  closesCarriedNote,
  MASTER_POST,
  postAnswersMessage,
  postAnswersOf,
  postProjectOf,
} from './thread-answer.js';

/** A message older than this is no one's wait any more. */
const STALE_AFTER_MS = 3 * 24 * 60 * 60_000;

/**
 * A fact core recorded for a thread (a promised piece of work reached production, a followed item's
 * result) is carried until a post answers it, never dropped by age (ISS-1885, BC-11): a person was
 * promised it. Only a month stops a note nobody could still act on.
 */
export const CORE_NOTE_STALE_AFTER_MS = 30 * 24 * 60 * 60_000;

/**
 * The age at which a carried note nobody answered stops being a master's wait and is put to the owner
 * instead (`master-voice-notes.ts:escalateStaleNotes`, ISS-1965): a week. A note leaves the owed list
 * past it only with that escalation recorded on it (`output.escalated`); one that could not be
 * escalated stays listed.
 */
export const CARRIED_NOTE_BOUND_MS = 7 * 24 * 60 * 60_000;

/** The author a core-recorded fact is listed under. */
export const CORE_NOTE_AUTHOR = 'Forge (a fact it recorded for this thread)';

/**
 * A core fact that asks nothing: a report (a daily review, a release check, handed to be relayed) and the
 * fact core states of itself (`tell: 'core'`, a limit reached). Informational: no question is owed, no
 * person waits. Rendered over the unaliased `support_actions` table, as `thread-answer.ts` is.
 */
export const asksNothing: SQL = sql`(${supportActions.input}->'report' IS NOT NULL OR COALESCE(${supportActions.input}->>'tell', '') = 'core')`;

/** SQL: the note's case is resolved, so its answer is told and nobody waits on it. */
export const ofResolvedCase: SQL = sql`EXISTS (SELECT 1 FROM cases c WHERE c.id::text = ${supportActions.input}->>'case' AND c.state = 'resolved')`;

/**
 * SQL: the note hands a parked Forge question's round (`question-task.ts:handQuestionToChannelAgent`,
 * `input.forgeQuestion` and `input.round`) and the record has settled that round: the question is
 * answered, void or expired, or a later round was asked. Answered on the record is answered here
 * (ISS-1980): the room agent's `answer_question` may be refused to a master-voiced room, so no act of
 * the room's thread ever closes the note, and the question's own status is the one answer there is.
 */
export const ofSettledQuestion: SQL = sql`EXISTS (
  SELECT 1 FROM agent_questions q
   WHERE q.id::text = ${supportActions.input}->>'forgeQuestion'
     AND (q.status IN ('answered', 'void', 'expired')
          OR jsonb_array_length(q.steps) > COALESCE((${supportActions.input}->>'round')::int, jsonb_array_length(q.steps))))`;

export interface HeardMessage {
  /** The `message_in` row. */
  id: string;
  rid: string;
  thread: string;
  /** The chat message id; for an edit, the message it corrects. */
  messageId: string | null;
  author: string | null;
  text: string;
  /** True where this line is a later version of a message already recorded. */
  edit: boolean;
  createdAt: Date;
  answered: boolean;
  /** True where this is a fact core recorded for the thread (`input.note`), not a member's message. */
  core?: boolean;
  /** Why this master was chosen for it (`master-voice-reach.ts`); absent on a row recorded before the basis was kept. */
  basis?: VoicedBasis;
  answeredBy?: { project: string; at: string };
  /**
   * The projects the receiver placed this message on, named, where it is NOT this master's project's but sits in
   * this project's own recorded thread (ISS-2227): the owner wrote it in this project's thread, another
   * project was placed on it, and the one claim cannot be told to hold what the work needs. It stays owed here
   * beside the claimer, and a post of this project answers it as one of the claimer's does.
   */
  claimedBy?: string[];
}

export const ANSWERED_BY_OTHER_SHOWN_MS = 6 * 60 * 60_000;

const handedOf = (r: { handedAt: string | null }): Date | undefined =>
  r.handedAt && !Number.isNaN(Date.parse(r.handedAt)) ? new Date(r.handedAt) : undefined;

/** Messages the master of `projectId` was woken for whose thread nothing has answered since, oldest first. */
export const roomMessagesOwed = async (projectId: string, now: Date = new Date()) => {
  const placedOnIt = sql`${supportActions.output}->'voiced'->'projects' @> to_jsonb(${projectId}::text)`;
  // a message of the project's own recorded thread stays owed here when the receiver placed it on another project alone (ISS-2227)
  const own: SQL[] = [];
  for (const room of await heldRoomsOfProject(projectId)) {
    const thread = await projectThreadOfRoom(room, projectId);
    if (thread)
      own.push(sql`(${supportRooms.rid} = ${room.rid} AND ${supportActions.thread} = ${thread})`);
  }
  const claimedElsewhere =
    own.length === 0
      ? sql`false`
      : sql`(${sql.join(own, sql` OR `)}) AND jsonb_array_length(COALESCE(${supportActions.output}->'voiced'->'projects', '[]'::jsonb)) > 0`;
  return owedRead(sql`(${placedOnIt} OR (${claimedElsewhere}))`, now, projectId);
};

export const roomMessagesOwedOn = (roomId: string, now: Date = new Date()) =>
  owedRead(
    sql`${supportActions.roomId} = ${roomId}::uuid AND jsonb_array_length(COALESCE(${supportActions.output}->'voiced'->'projects', '[]'::jsonb)) > 0`,
    now,
  );

/**
 * A message placed on another project in this project's own thread is owed here too, with who claimed
 * it (ISS-2227): the claimers by row id, the row's projects widened to hold `forProject`.
 */
function claimedByOf(
  rows: { id: string; actorKind: string; projects: unknown }[],
  forProject: string | undefined,
): Map<string, string[]> {
  const claimedBy = new Map<string, string[]>();
  for (const r of rows) {
    const placed = answersOfRow(r.projects as never);
    if (forProject && r.actorKind !== 'core' && placed.length > 0 && !placed.includes(forProject)) {
      claimedBy.set(r.id, placed);
      (r as { projects: unknown }).projects = [...placed, forProject];
    }
  }
  return claimedBy;
}

async function owedRead(
  scope: SQL,
  now: Date,
  forProject?: string,
): Promise<(HeardMessage & { sinceMs: number })[]> {
  const rows = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      externalId: supportActions.externalId,
      actorKey: supportActions.actorKey,
      actorLabel: supportActions.actorLabel,
      actorKind: supportActions.actorKind,
      input: supportActions.input,
      basis: sql<VoicedBasis | null>`${supportActions.output}->'voiced'->>'basis'`,
      projects: sql<unknown>`${supportActions.output}->'voiced'->'projects'`,
      backlog: sql<boolean>`COALESCE((${supportActions.output}->'voiced'->>'backlog')::boolean, false)`,
      handedAt: sql<string | null>`${supportActions.output}->'receiver'->>'at'`,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        scope,
        NOT_IN_RECEIVER,
        or(
          and(
            eq(supportActions.actorKind, 'member'),
            gt(supportActions.createdAt, new Date(now.getTime() - STALE_AFTER_MS)),
            sql`NOT ${placedAsExchange}`,
            sql`NOT (${supportActions.output}->'voiced' ? 'retracted')`,
          ),
          and(
            eq(supportActions.actorKind, 'core'),
            sql`${supportActions.input}->>'note' IS NOT NULL`,
            // a fact that asks nothing, or of a resolved case, is no one's wait (ISS-1965)
            sql`NOT ${asksNothing}`,
            sql`NOT ${ofResolvedCase}`,
            // nor one handing a question round the record has settled (ISS-1980)
            sql`NOT ${ofSettledQuestion}`,
            // past the bound it is the owner's, once it was put to him (`escalateStaleNotes`)
            or(
              sql`${supportActions.output}->'escalated' IS NULL`,
              gt(supportActions.createdAt, new Date(now.getTime() - CARRIED_NOTE_BOUND_MS)),
            ),
            gt(supportActions.createdAt, new Date(now.getTime() - CORE_NOTE_STALE_AFTER_MS)),
          ),
        ),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  if (rows.length === 0) return [];
  const claimedBy = claimedByOf(rows, forProject);
  const answers = await db
    .select({
      rid: supportRooms.rid,
      thread: supportActions.thread,
      at: supportActions.createdAt,
      tool: supportActions.tool,
      named: sql<unknown>`${postAnswersOf}`,
      project: sql<string | null>`${postProjectOf}`,
      // a core note is closed by more than a post (`closesCarriedNote`); a member's message only by one
      post: sql<boolean>`${answersThread}`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        // an answer stored on any record of the chat room answers it: a room several projects bind has one each
        inArray(supportRooms.rid, [...new Set(rows.map((r) => r.rid))]),
        gt(supportActions.createdAt, rows[0]?.createdAt as Date),
        closesCarriedNote,
      ),
    );
  const settlers = (r: (typeof rows)[number]) =>
    answers.filter(
      (a) =>
        a.rid === r.rid &&
        a.thread === r.thread &&
        a.at > r.createdAt &&
        a.post &&
        postAnswersMessage(
          { at: a.at, tool: a.tool, answers: answersOfRow(a.named), project: a.project },
          {
            id: r.id,
            createdAt: r.createdAt,
            handedAt: handedOf(r),
            projects: answersOfRow(r.projects),
          },
        ),
    );
  const answeredByOther = (r: (typeof rows)[number]) => {
    if (!forProject || r.actorKind === 'core') return null;
    const settled = settlers(r);
    if (settled.length === 0) return null;
    if (settled.some((a) => a.tool !== MASTER_POST || a.project === forProject)) return null;
    const last = settled.reduce((x, y) => (y.at > x.at ? y : x));
    return now.getTime() - last.at.getTime() <= ANSWERED_BY_OTHER_SHOWN_MS && last.project
      ? { project: last.project, at: last.at }
      : null;
  };
  const projectNames = new Map<string, string>();
  const unanswered = rows
    .map((r) => {
      const input = r.input as { text?: unknown; note?: unknown; editOf?: unknown } | null;
      const core = r.actorKind === 'core';
      const other = answeredByOther(r);
      if (other) projectNames.set(other.project, other.project);
      for (const id of claimedBy.get(r.id) ?? []) projectNames.set(id, id);
      return {
        core,
        id: r.id,
        rid: r.rid,
        thread: r.thread,
        messageId: typeof input?.editOf === 'string' ? input.editOf : r.externalId,
        author: core ? CORE_NOTE_AUTHOR : r.actorLabel,
        text: String(core ? (input?.note ?? '') : (input?.text ?? '')),
        edit: typeof input?.editOf === 'string',
        ...(r.basis ? { basis: r.basis } : {}),
        createdAt: r.createdAt,
        other,
        claimedBy: claimedBy.get(r.id) ?? [],
        answered: core
          ? answers.some((a) => a.rid === r.rid && a.thread === r.thread && a.at > r.createdAt)
          : settlers(r).length > 0,
        sinceMs: Math.max(0, now.getTime() - r.createdAt.getTime()),
      };
    })
    .filter((m) => !m.answered || m.other);
  if (projectNames.size > 0) {
    const named = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(inArray(projects.id, [...projectNames.keys()]));
    for (const n of named) projectNames.set(n.id, n.name);
  }
  // and only a person's open question: a bot's post, a machine notice and a message with a later post
  // in its thread, on any record of the chat room, are no master's wait, whoever recorded a block on it
  // (`master-voice-person.ts`); read here so it holds for rows recorded live as for those a sweep carried
  const keep = new Set<string>();
  for (const rid of new Set(unanswered.map((m) => m.rid))) {
    // a core fact is no person's question: it is owed until a post answers it, whoever is in the thread
    const ofRid = rows
      .filter((r) => r.rid === rid && r.actorKind !== 'core')
      .map((r) => ({ ...r, handedAt: handedOf(r), projects: answersOfRow(r.projects) }));
    const { persons, open } = await personsReading(rid, ofRid);
    for (const id of open) keep.add(id);
    const shown = new Set(unanswered.filter((m) => m.other).map((m) => m.id));
    for (const p of persons) if (shown.has(p.id)) keep.add(p.id);
  }
  // one fact owed once: copies of it on several records of the room, or recorded twice, are one wait (ISS-1965)
  const seen = new Set<string>();
  return unanswered
    .filter((m) => m.core || keep.has(m.id))
    .filter((m) => m.other || !m.answered)
    .filter((m) => {
      if (!m.core) return true;
      const key = `${m.rid}\u0000${m.thread}\u0000${m.text}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(({ other, answered: _answered, claimedBy: claimed, ...m }) => ({
      ...m,
      ...(claimed.length > 0 ? { claimedBy: claimed.map((id) => projectNames.get(id) ?? id) } : {}),
      answered: Boolean(other),
      ...(other
        ? {
            answeredBy: {
              project: projectNames.get(other.project) ?? other.project,
              at: other.at.toISOString(),
            },
          }
        : {}),
    }));
}

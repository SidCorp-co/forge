import { and, asc, eq, gt, inArray, or, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema-projects.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { type HeardAuthor, raisedByWaitOf } from './hold-waiter-owed.js';
import { personsReading } from './master-voice-person.js';
import type { VoicedBasis } from './master-voice-reach.js';
import { boundRidsOf, owedByReach } from './owed-reach.js';
import { ownThreadsOf } from './own-threads.js';
import { isExchange } from './placed-exchange.js';
import {
  mayBePlacedOn,
  type PlacedPoint,
  placedAnywhere,
  placedOn,
  placedPointsOf,
  pointsKey,
} from './placed-owner.js';
import { NOT_IN_RECEIVER } from './receiver-state.js';
import {
  answersOfRow,
  answersThread,
  closesCarriedNote,
  postAcknowledges,
  postAnswersOf,
  postProjectOf,
  postPromisedOf,
  postReadOf,
  postSettlesOwed,
  settlesNamedOnly,
} from './thread-answer.js';

/** SQL: the retract mark migration 0802 wrote on a row the 13:08Z startup sweep carried in error (no `at`, no `answeredBy`). */
export const carriedInError: SQL = sql`(${supportActions.output}->'voiced'->'retracted'->>'issue' = 'ISS-2207'
  AND NOT (${supportActions.output}->'voiced'->'retracted' ? 'at')
  AND NOT (${supportActions.output}->'voiced'->'retracted' ? 'answeredBy'))`;

/** A message older than this is no one's wait any more. */
export const OWED_STALE_AFTER_MS = 3 * 24 * 60 * 60_000;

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

/** SQL: the note's case (`case`, or a wait naming `case:<id>`) is resolved, so nobody waits on it. */
const uuidOfText = (text: SQL): SQL =>
  sql`(CASE WHEN ${text} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (${text})::uuid END)`;

export const ofResolvedCase: SQL = sql`EXISTS (SELECT 1 FROM cases c WHERE c.id = ${uuidOfText(sql`COALESCE(${supportActions.input}->>'case', substring(${supportActions.input}->>'wait' from '^case:(.+)$'))`)} AND c.state = 'resolved')`;

export const ofSettledQuestion: SQL = sql`EXISTS (
  SELECT 1 FROM agent_questions q LEFT JOIN issues qi ON qi.id = q.issue_id
   WHERE q.id = ${uuidOfText(sql`COALESCE(${supportActions.input}->>'forgeQuestion', ${supportActions.input}->>'wait')`)}
     AND (q.status IN ('answered', 'void', 'expired')
          OR qi.status IN ('closed', 'dropped')
          OR CASE WHEN ${supportActions.input} ? 'forgeQuestion'
                  THEN jsonb_array_length(q.steps) > COALESCE((${supportActions.input}->>'round')::int, jsonb_array_length(q.steps))
                  ELSE false END))`;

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
  undeliverable?: string;
}

export const ANSWERED_BY_OTHER_SHOWN_MS = 6 * 60 * 60_000;

const handedOf = (r: { handedAt: string | null }): Date | undefined =>
  r.handedAt && !Number.isNaN(Date.parse(r.handedAt)) ? new Date(r.handedAt) : undefined;

const messageOf = (r: {
  id: string;
  createdAt: Date;
  handedAt: string | null;
  projects: unknown;
}) => ({
  id: r.id,
  createdAt: r.createdAt,
  handedAt: handedOf(r),
  projects: answersOfRow(r.projects),
});

/** Messages the master of `projectId` was woken for whose thread nothing has answered since, oldest first. */
export const roomMessagesOwed = async (
  projectId: string,
  now: Date = new Date(),
  signal?: AbortSignal,
): Promise<(HeardMessage & { sinceMs: number })[]> => {
  // owed to a project is where the receiver PLACED it (the tree), else where the row was voiced (ISS-2193, ISS-2227)
  // a message of the project's own recorded thread stays owed here when the receiver placed it on another project alone (ISS-2227);
  // the thread's rooms include a shared room another project holds
  const [ownThreads, bound] = await Promise.all([ownThreadsOf(projectId), boundRidsOf(projectId)]);
  const own = ownThreads.map(
    (t) => sql`(${supportRooms.rid} = ${t.rid} AND ${supportActions.thread} = ${t.thread})`,
  );
  const loose = sql`(${supportActions.output}->'voiced'->'projects' @> to_jsonb(${projectId}::text)
    OR ${mayBePlacedOn(projectId)}
    OR ${own.length === 0 ? sql`false` : sql`(${sql.join(own, sql` OR `)})`}
    OR ${bound.length === 0 ? sql`false` : and(eq(supportActions.actorKind, 'member'), inArray(supportRooms.rid, bound))})`;
  const voicedAny = (r: OwedRow) => answersOfRow(r.projects).length > 0;
  const keep = (r: OwedRow, points: readonly PlacedPoint[]) =>
    answersOfRow(r.projects).includes(projectId) ||
    placedOn(points, projectId) ||
    ((ownThreads.some((t) => t.rid === r.rid && t.thread === r.thread) ||
      (r.actorKind === 'member' && bound.includes(r.rid))) &&
      (voicedAny(r) || placedAnywhere(points)));
  signal?.throwIfAborted();
  const owed = await owedRead({ loose, keep }, now, projectId, ownThreads, signal);
  return owed.map(({ acknowledged: _acknowledged, ...m }) => m);
};

export const roomMessagesOwedOn = (roomId: string, now: Date = new Date()) =>
  owedRead(
    {
      loose: sql`${supportActions.roomId} = ${roomId}::uuid AND jsonb_array_length(COALESCE(${supportActions.output}->'voiced'->'projects', '[]'::jsonb)) > 0`,
      keep: () => true,
    },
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

const whyUndeliverable = (why: ReadonlyMap<string, string>, id: string) => {
  const reason = why.get(id);
  return reason ? { undeliverable: reason } : {};
};

async function nameProjects(names: Map<string, string>): Promise<void> {
  if (names.size === 0) return;
  const named = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(inArray(projects.id, [...names.keys()]));
  for (const n of named) names.set(n.id, n.name);
}

function answersAfter(rids: string[], since: Date | undefined, threads?: string[]) {
  return Promise.resolve(
    db
      .select({
        rid: supportRooms.rid,
        thread: supportActions.thread,
        at: supportActions.createdAt,
        tool: supportActions.tool,
        named: sql<unknown>`${postAnswersOf}`,
        project: sql<string | null>`${postProjectOf}`,
        promised: sql<boolean>`${postPromisedOf}`,
        post: sql<boolean>`${answersThread}`,
      })
      .from(supportActions)
      .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
      .where(
        and(
          // an answer stored on any record of the chat room answers it: a room several projects bind has one each
          inArray(supportRooms.rid, rids),
          threads ? inArray(supportActions.thread, threads) : undefined,
          gt(supportActions.createdAt, since as Date),
          closesCarriedNote,
        ),
      ),
  );
}

const acknowledgedBy = (
  answers: Awaited<ReturnType<typeof answersAfter>>,
  r: Parameters<typeof messageOf>[0] & { rid: string; thread: string },
) =>
  answers.some(
    (a) =>
      a.rid === r.rid &&
      a.post &&
      (a.thread === r.thread || answersOfRow(a.named).includes(r.id)) &&
      postAcknowledges(postReadOf(a), messageOf(r)),
  );

interface OwedRow {
  id: string;
  rid: string;
  thread: string;
  actorKind: string;
  projects: unknown;
}

interface OwedScope {
  loose: SQL;
  keep: (row: OwedRow, points: readonly PlacedPoint[]) => boolean;
}

// a retract mark 0802 wrote in error (no `at`, no `answeredBy`) leaves a row still placed on this project owed (ISS-2193)
function keptOwed(
  r: OwedRow & { retracted: boolean | null; carried: boolean } & Parameters<typeof pointsKey>[0],
  points: ReadonlyMap<string, readonly PlacedPoint[]>,
  scope: OwedScope,
  forProject: string | undefined,
  raised: ReadonlySet<string>,
): boolean {
  const at = points.get(pointsKey(r)) ?? [];
  if (!scope.keep(r, at)) return false;
  if (r.actorKind !== 'member') return true;
  const voiced =
    r.retracted === false ||
    (r.carried && (forProject ? placedOn(at, forProject) : placedAnywhere(at)));
  return voiced && (!isExchange(at) || raised.has(r.id));
}

const exchangesOwedByWait = (
  rows: readonly (HeardAuthor & Parameters<typeof pointsKey>[0])[],
  points: ReadonlyMap<string, readonly PlacedPoint[]>,
  forProject: string | undefined,
  now: Date,
): Promise<Set<string>> =>
  forProject
    ? raisedByWaitOf(
        forProject,
        rows.filter((r) => isExchange(points.get(pointsKey(r)) ?? [])),
        now,
      )
    : Promise.resolve(new Set());

async function owedRead(
  scope: OwedScope,
  now: Date,
  forProject?: string,
  ownThreads: readonly { rid: string; thread: string }[] = [],
  signal?: AbortSignal,
): Promise<(HeardMessage & { sinceMs: number; acknowledged: boolean })[]> {
  const scanned = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      conversationId: supportActions.conversationId,
      externalId: supportActions.externalId,
      actorKey: supportActions.actorKey,
      actorLabel: supportActions.actorLabel,
      actorKind: supportActions.actorKind,
      input: supportActions.input,
      basis: sql<VoicedBasis | null>`${supportActions.output}->'voiced'->>'basis'`,
      projects: sql<unknown>`${supportActions.output}->'voiced'->'projects'`,
      backlog: sql<boolean>`COALESCE((${supportActions.output}->'voiced'->>'backlog')::boolean, false)`,
      handedAt: sql<string | null>`${supportActions.output}->'receiver'->>'at'`,
      retracted: sql<boolean | null>`(${supportActions.output}->'voiced' ? 'retracted')`,
      carried: sql<boolean>`COALESCE(${carriedInError}, false)`,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        scope.loose,
        NOT_IN_RECEIVER,
        or(
          and(
            eq(supportActions.actorKind, 'member'),
            gt(supportActions.createdAt, new Date(now.getTime() - OWED_STALE_AFTER_MS)),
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
  signal?.throwIfAborted();
  const points = await placedPointsOf(scanned);
  const raised = await exchangesOwedByWait(scanned, points, forProject, now);
  const rows = scanned.filter((r) => keptOwed(r, points, scope, forProject, raised));
  const threads = forProject ? [...new Set(rows.map((r) => r.thread))] : undefined;
  const rids = [...new Set(rows.map((r) => r.rid))];
  const answersRead = rows.length === 0 ? null : answersAfter(rids, rows[0]?.createdAt, threads);
  answersRead?.catch(() => undefined);
  const undeliverable = forProject
    ? await owedByReach(rows, forProject, ownThreads, points)
    : new Map<string, string>();
  if (!answersRead) return [];
  const claimedBy = claimedByOf(rows, forProject);
  const answers = await answersRead;
  const settlers = (r: (typeof rows)[number]) =>
    answers.filter(
      (a) =>
        a.rid === r.rid &&
        a.thread === r.thread &&
        a.at > r.createdAt &&
        a.post &&
        postSettlesOwed(postReadOf(a), messageOf(r)),
    );
  const answeredByOther = (r: (typeof rows)[number]) => {
    if (!forProject || r.actorKind === 'core') return null;
    const settled = settlers(r);
    if (settled.length === 0) return null;
    if (settled.some((a) => !settlesNamedOnly(a.tool) || a.project === forProject)) return null;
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
        ...whyUndeliverable(undeliverable, r.id),
        answered: core
          ? answers.some((a) => a.rid === r.rid && a.thread === r.thread && a.at > r.createdAt)
          : settlers(r).length > 0,
        acknowledged: !forProject && !core && acknowledgedBy(answers, r),
        sinceMs: Math.max(0, now.getTime() - r.createdAt.getTime()),
      };
    })
    .filter((m) => !m.answered || m.other);
  await nameProjects(projectNames);
  // only a person's open question is a wait (`master-voice-person.ts`), read here for live rows as for swept ones
  const keep = new Set<string>();
  signal?.throwIfAborted();
  const shown = new Set(unanswered.filter((m) => m.other).map((m) => m.id));
  const readings = await Promise.all(
    [...new Set(unanswered.map((m) => m.rid))].map((rid) =>
      personsReading(
        rid,
        rows
          .filter((r) => r.rid === rid && r.actorKind !== 'core')
          .map((r) => ({ ...r, handedAt: handedOf(r), projects: answersOfRow(r.projects) })),
        forProject,
      ),
    ),
  );
  for (const { persons, open } of readings) {
    for (const id of open) keep.add(id);
    for (const p of persons) if (shown.has(p.id)) keep.add(p.id);
  }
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

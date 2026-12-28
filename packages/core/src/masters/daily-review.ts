import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import type { DailyReviewFireRefusal } from '@forge/contracts/schedules';
import { sql } from 'drizzle-orm';
import { FORGE_SAYS, requestSessionSend } from '../agent-sessions/index.js';
import { db } from '../db/client.js';
import { terminalAgentSessionStatuses } from '../db/schema.js';
import { masterSilentSql } from '../devices/index.js';
import { guideRef } from '../guides/index.js';
import { unwitnessedWatchLine } from '../issues/index.js';
import { mastersPorts } from './ports.js';

const rowsOf = <T>(r: unknown) => [...(r as Iterable<T>)];

/** The project's own thread in an operations room, as the room's binding records it (ISS-934). */
export interface ProjectThreadRef {
  rid: string;
  thread: string;
}

/** A room the project's own binding keeps to it alone, its dev room, and its thread there where one is recorded. */
export interface ProjectDevRoomRef {
  rid: string;
  thread: string | null;
}

/** What one daily review fire came to. */
export type DailyReviewDelivery =
  | { kind: 'delivered'; sessionId: string; published: boolean }
  | { kind: 'missed'; code: DailyReviewFireRefusal; detail: string };

/** The window a review covers: the day before the fire. */
const DAILY_REVIEW_WINDOW_MS = 24 * 60 * 60 * 1000;

interface MasterRow {
  id: string;
  silent: boolean;
  device_name: string | null;
}

/** The project's live master sessions, the one whose box spoke last first. */
async function liveMasters(projectId: string): Promise<MasterRow[]> {
  const terminal = sql.join(
    terminalAgentSessionStatuses.map((s) => sql`${s}`),
    sql`, `,
  );
  return rowsOf<MasterRow>(
    await db.execute(sql`
      SELECT s.id, ${masterSilentSql('s')} AS silent, d.name AS device_name
        FROM agent_sessions s
        LEFT JOIN devices d ON d.id = s.device_id
       WHERE s.project_id = ${projectId}
         AND s.kind = ${MASTER_SESSION_KIND}
         AND s.status NOT IN (${terminal})
       ORDER BY ${masterSilentSql('s')} ASC, s.created_at DESC`),
  );
}

/**
 * Where the project's Sentry issues are read (ISS-973): one link per target where the binding declares
 * several, since a bare read is refused SENTRY_TARGET_AMBIGUOUS there; the bare route where one read
 * answers; none where no Sentry is bound (`integrations/sentry/agent-read.ts:sentryReadTargets`).
 */
function sentryLinks(at: (path: string) => string, targets: readonly string[] | null): string[] {
  const door = at('/integrations/sentry/issues');
  if (targets === null) return [];
  if (targets.length === 0) return [door];
  return targets.map((label) => `${door}?target=${encodeURIComponent(label)}`);
}

/**
 * What changed on the project since the last review was handed, as a count: issues touched, runs
 * started and room turns or acts. Zero is a day the master has nothing to report, so no brief is
 * handed (ISS-2139: a scheduled run is woken by a change, never by the clock alone).
 */
export async function changesSinceLastReview(
  projectId: string,
  windowStart: Date,
): Promise<{ since: Date; changes: number }> {
  const [last] = rowsOf<{ at: Date | string | null }>(
    await db.execute(sql`
      SELECT max(i.send_requested_at) AS at
        FROM session_inbox i
        JOIN agent_sessions s ON s.id = i.agent_session_id
       WHERE s.project_id = ${projectId} AND i.intent_id LIKE ${`daily-review:${projectId}:%`}`),
  );
  const since = last?.at ? new Date(last.at) : windowStart;
  const [row] = rowsOf<{ n: number | string }>(
    await db.execute(sql`
      SELECT (SELECT count(*) FROM issues WHERE project_id = ${projectId} AND updated_at > ${since.toISOString()}::timestamptz)
           + (SELECT count(*) FROM agent_sessions WHERE project_id = ${projectId} AND kind <> ${MASTER_SESSION_KIND} AND created_at > ${since.toISOString()}::timestamptz)
           + (SELECT count(*) FROM support_actions WHERE project_id = ${projectId} AND created_at > ${since.toISOString()}::timestamptz)
           AS n`),
  );
  return { since, changes: Number(row?.n ?? 0) };
}

/** The brief: a goal, the window and where its facts are read. Never the report itself. */
export function dailyReviewBrief(args: {
  projectId: string;
  slug: string;
  since: Date;
  until: Date;
  threads: readonly ProjectThreadRef[];
  /** The project's own dev rooms (`projectDevRoomsOf`): where bound, the review goes there, not to `threads`. */
  devRooms?: readonly ProjectDevRoomRef[] | undefined;
  /** The Sentry read's target labels (`sentryReadTargets`): null with no binding, empty for one bare read. */
  sentryTargets: readonly string[] | null;
  /** The day's reply metrics line (`support/reply-metrics.ts:replyMetricsLine`), carried in the review (ISS-1524). */
  replyMetrics?: string | undefined;
  /** The watches that reached their deadline with nothing observed (`issues/watches/watch-settle.ts:unwitnessedWatchLine`, ISS-1638): the owner's line, blocking nothing. */
  unwitnessedWatches?: string | null | undefined;
}): string {
  const at = (path: string) => `/api/projects/${args.projectId}${path}`;
  const devRooms = args.devRooms ?? [];
  const home =
    devRooms.length > 0
      ? `the project's own dev room (${devRooms.map((r) => `room ${r.rid}`).join(' or ')}, which its binding keeps to this project alone)`
      : "the project's Forge-Communicate thread";
  const facts = [
    at('/releases'),
    at('/runs/standing?scope=finished'),
    at('/runs/standing?scope=live'),
    at('/issues/standing?scope=open'),
    ...sentryLinks(at, args.sentryTargets),
    at('/support/rooms'),
    at('/support/turns'),
    `${at(`/support/rooms/<roomId>/actions?since=${args.since.toISOString()}&until=${args.until.toISOString()}`)} (<roomId> the room's id from /support/rooms, never a Rocket.Chat rid)`,
    `${at(`/support/rooms/<roomId>/day?since=${args.since.toISOString()}&until=${args.until.toISOString()}`)} (each room's line: its corrections and re-asks per turn, what it said a screen shows without a look, and the owner's messages left 30 minutes or more unanswered)`,
  ];
  return [
    `Daily review for ${args.slug}, ${args.since.toISOString()} to ${args.until.toISOString()} (ISS-862).`,
    `Goal: tell the owner how the project's day went, short, in Vietnamese, in your own words, in ${home}: what shipped and is live, what is in flight, what is blocked and on whom, and what you found and folded into the next batch.`,
    'Then hunt on your own for what to fix, optimise or build: Sentry errors, production logs and slow endpoints, failed or flaky runs, UX rough edges, debt, and your own backlog. File or fix what you find, and fold it into the running batch.',
    `Audit (owner, 2026-11-02, product-delivery-audit-loop): read the day's channel conversations and how each ended (who asked, what the agent answered, what was left open or answered wrong), turn what you find into product items (feedback, a requirement revision) folded into the next batch, and raise a decision only the owner can take in ${home.replace("the project's", "this project's")}, never in a room its users read.`,
    `Facts: ${facts.join(' · ')}.`,
    `Learning (ISS-867): say what the day taught, the lessons approved and the approved lessons whose mistake was made again, from ${at(`/lessons/learned?since=${args.since.toISOString()}&until=${args.until.toISOString()}`)}; read a lesson by its slug at ${at('/knowledge/<slug>')}. A repeat is a lesson an agent did not apply: find why (not read, unclear, wrongly scoped) and fix that, or report a confusion on it.`,
    `Module map (ISS-1256): read ${at('/modules/map')}. For each module the day's work touched that gained no term or rule, write what that work named (${guideRef('issue-flow')}, Land, mark, move, step 5); place each Unplaced record whose home you know by what it is about (PUT ${at('/modules/placements')} { type, ref, module }), and leave one you are unsure of.`,
    ...(args.replyMetrics
      ? [
          `Reply metrics (ISS-1524, counted from the reply and audit records, no message read): ${args.replyMetrics}. Carry it as one line in the report, in your own words; a rule that fails often, or replies that run long, is a finding for the room agent's guide, fixed in the text it reads.`,
        ]
      : []),
    ...(args.unwitnessedWatches
      ? [
          `Watches (ISS-1638): ${args.unwitnessedWatches} Carry it as one line in the report, in your own words: a watch nobody saw is an expectation to re-aim or retire, never a block.`,
        ]
      : []),
    `Open product questions: read ${`/api/questions?projectId=${args.projectId}&status=open`}; each carries \`facts\` (age, duplicateOf, heardSince, owedBy, namedDecider, onIssue). Core posts none of them to any room: settle a duplicate or one the thread already answered, and ask the rest yourself, once, in the room's language, through the room's bot.`,
    devRooms.length > 0
      ? devRoomPostLine(at('/support/master-posts'), devRooms)
      : postLine(at('/support/master-posts'), args.slug, args.threads),
  ].join('\n');
}

/**
 * Where the review is posted (ISS-934): the project's own thread in the Forge-Communicate room, as
 * that room's binding records it in `operations.threads`. With none recorded, a post there is refused
 * by name, so the line says where to record one first.
 */
function postLine(door: string, slug: string, threads: readonly ProjectThreadRef[]): string {
  if (threads.length === 0) {
    return `Post: no Forge-Communicate thread is recorded for ${slug}, so a post naming no thread is refused SUPPORT_PROJECT_THREAD_UNRECORDED rather than land at the room's top level: POST ${door} { text, report, rid, thread } naming this project's own thread there, one its members already wrote in (any other is refused SUPPORT_THREAD_UNKNOWN). To record that thread so a post finds it without naming it, GET /api/projects/<id>/bindings/<bindingId> for the binding naming the room, then PUT it back as { baseRevision, document } with \`document.target.operations.threads["<rid>"]["${slug}"]\` set to the thread (ISS-1086: \`operations\` at the document's top level is refused UNKNOWN_KEY). Never post in a room whose readers are users.`;
  }
  const where = threads.map((t) => `thread ${t.thread} of room ${t.rid}`).join(', or ');
  return `Post: POST ${door} { text, report: "daily review <date>", rid, thread }, rid naming the Forge-Communicate room and thread this project's own there: it lands in ${where}, never at the room's top level and never in a room whose readers are users.`;
}

/**
 * Where the review is posted when the project's own binding keeps a dev room to it (owner
 * 2026-12-28): there, in its recorded thread where one is, never in the shared room's thread.
 */
function devRoomPostLine(door: string, rooms: readonly ProjectDevRoomRef[]): string {
  const where = rooms
    .map((r) =>
      r.thread
        ? `rid ${r.rid} with thread ${r.thread}, the project's thread there`
        : `rid ${r.rid} with no thread, which lands in the report thread of that room`,
    )
    .join(', or ');
  return `Post: POST ${door} { text, report: "daily review <date>", rid, thread? } in this project's own dev room: ${where}; never in the organization's shared room and never in a room whose readers are users.`;
}

/** Hand the project's master its review brief, or say by name why no master took it. */
export async function deliverDailyReview(args: {
  projectId: string;
  slug: string;
  fireId: string;
  wakeNote?: string | null;
  at: Date;
  threads: readonly ProjectThreadRef[];
  devRooms?: readonly ProjectDevRoomRef[] | undefined;
  sentryTargets: readonly string[] | null;
}): Promise<DailyReviewDelivery> {
  // one review per project per UTC day, whatever fired it (ISS-1813): the intent is the day's, so a
  // second fire is refused by name rather than typed into the pane again
  const intentId = `daily-review:${args.projectId}:${args.at.toISOString().slice(0, 10)}`;
  const [already] = rowsOf<{ session_id: string }>(
    await db.execute(sql`
      SELECT i.agent_session_id AS session_id
        FROM session_inbox i
        JOIN agent_sessions s ON s.id = i.agent_session_id
       WHERE s.project_id = ${args.projectId} AND i.intent_id = ${intentId}
       LIMIT 1`),
  );
  if (already) {
    return {
      kind: 'missed',
      code: 'DAILY_REVIEW_ALREADY_TODAY',
      detail: `${args.slug}'s daily review for ${intentId.slice(-10)} (UTC) was already handed to master session ${already.session_id}: this fire handed nothing, and the next UTC day's fire hands the next`,
    };
  }
  const delta = await changesSinceLastReview(
    args.projectId,
    new Date(args.at.getTime() - DAILY_REVIEW_WINDOW_MS),
  );
  if (delta.changes === 0) {
    return {
      kind: 'missed',
      code: 'DAILY_REVIEW_NO_DELTA',
      detail: `${args.slug} changed nothing since ${delta.since.toISOString()} (no issue touched, no run started, no room turn): no brief was handed, and the next fire reads again`,
    };
  }
  const masters = await liveMasters(args.projectId);
  const master = masters[0];
  if (!master) {
    return {
      kind: 'missed',
      code: 'DAILY_REVIEW_NO_MASTER',
      detail: `${args.slug} has no live master session to hand the daily review to: the review was missed, and the next fire tries again`,
    };
  }
  if (master.silent) {
    return {
      kind: 'missed',
      code: 'DAILY_REVIEW_MASTER_SILENT',
      detail: `${args.slug}'s master session ${master.id}${master.device_name ? ` on ${master.device_name}` : ''} has gone silent: the daily review was missed, and the next fire tries again`,
    };
  }
  const { published } = await requestSessionSend({
    agentSessionId: master.id,
    kind: 'inject',
    intentId,
    // Forge's own brief: delivered to the master as written, the box's instruction (ISS-1268 B4)
    from: FORGE_SAYS,
    body: `${args.wakeNote ? `${args.wakeNote}\n\n` : ''}${dailyReviewBrief({
      projectId: args.projectId,
      slug: args.slug,
      since: new Date(args.at.getTime() - DAILY_REVIEW_WINDOW_MS),
      until: args.at,
      threads: args.threads,
      devRooms: args.devRooms,
      sentryTargets: args.sentryTargets,
      unwitnessedWatches: await unwitnessedWatchLine(
        new Date(args.at.getTime() - DAILY_REVIEW_WINDOW_MS),
        args.at,
        args.projectId,
      ),
      replyMetrics: await mastersPorts().replyMetricsLine(
        args.projectId,
        new Date(args.at.getTime() - DAILY_REVIEW_WINDOW_MS),
        args.at,
      ),
    })}`,
  });
  return { kind: 'delivered', sessionId: master.id, published };
}

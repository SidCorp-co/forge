// ISS-1535 c5: per room, turns and posts started by internal events, waiting phrases, investigations per outcome post and reuse per case; read from rows, never a message's words.

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { STATE_READ_TOOLS } from './dated-reads.js';
import { ASKING_TOOLS } from './reply-investigation.js';

export const WAITING_PATTERN = [
  'đang\\s+(?:chờ|đợi)', // i18n-allow: the Vietnamese phrasing being counted
  'chờ\\s+(?:phản\\s+hồi|kết\\s+quả|xác\\s+nhận|bên)', // i18n-allow: the Vietnamese phrasing being counted
  '(?:chưa|không)\\s+(?:rõ|biết)', // i18n-allow: the Vietnamese phrasing being counted
  '(?:still\\s+)?waiting\\s+(?:for|on)',
  'not\\s+(?:yet\\s+)?known',
  '(?:do|does|did)\\s*(?:not|n.t)\\s+know',
].join('|');

export type CaseRule = 'internal_progress_post';

export interface TurnCounts {
  turns: number;
  internalTurns: number;
  internalPostingTurns: number;
}

export interface CaseRow {
  thread?: string;
  hedge: boolean;
  waiting?: boolean;
  internal?: boolean;
  decisions: number;
  investigations?: number | null;
}

export interface CaseFigures extends TurnCounts {
  internalPosts: number;
  internalProgressPosts: number;
  waiting: number;
  hedgeShare: number;
  outcomePosts: number;
  toolCallsPerOutcomePost: number;
  cases: number;
  reuseHitsPerCase: number;
}

const ratio = (n: number, d: number) => (d === 0 ? 0 : Math.round((100 * n) / d) / 100);

export function caseFiguresOf(
  rows: readonly CaseRow[],
  turns: TurnCounts | undefined,
  reuseHits: number,
): CaseFigures {
  const internal = rows.filter((r) => r.internal);
  const outcomes = rows.filter((r) => r.decisions === 0 && typeof r.investigations === 'number');
  const cases = new Set(rows.map((r) => r.thread).filter(Boolean)).size;
  return {
    turns: turns?.turns ?? 0,
    internalTurns: turns?.internalTurns ?? 0,
    internalPostingTurns: turns?.internalPostingTurns ?? 0,
    internalPosts: internal.length,
    internalProgressPosts: internal.filter((r) => r.hedge || r.waiting).length,
    waiting: rows.filter((r) => r.waiting).length,
    hedgeShare: ratio(rows.filter((r) => r.hedge || r.waiting).length, rows.length),
    outcomePosts: outcomes.length,
    toolCallsPerOutcomePost: ratio(
      outcomes.reduce((n, r) => n + (r.investigations ?? 0), 0),
      outcomes.length,
    ),
    cases,
    reuseHitsPerCase: ratio(reuseHits, cases),
  };
}

export function internalEventBreaches(
  m: CaseFigures & { room: string },
): { room: string; rule: CaseRule; detail: string }[] {
  return m.internalProgressPosts > 0
    ? [
        {
          room: m.room,
          rule: 'internal_progress_post',
          detail: `${m.internalProgressPosts} of ${m.internalPosts} posts no new message of the person started carry a waiting or not-checked phrase instead of the case's outcome, the bar is none: a case's events stay in the case until it has an outcome or an ask only the person can answer`,
        },
      ]
    : [];
}

const INVESTIGATION_TOOLS = sql.join(
  [...STATE_READ_TOOLS, ...ASKING_TOOLS].map((t) => sql`${t}`),
  sql`, `,
);

export const caseColumns = () => ({
  waiting: sql<boolean>`coalesce(${supportActions.input}->>'text', '') ~* ${WAITING_PATTERN}`,
  internal: sql<boolean>`not exists (
    select 1 from support_actions w
    where w.room_id = ${supportActions.roomId} and w.thread = ${supportActions.thread}
      and w.kind = 'message_in' and w.actor_kind = 'member' and w.created_at <= ${supportActions.createdAt}
      and w.created_at > coalesce((
        select max(p.created_at) from support_actions p
        where p.room_id = ${supportActions.roomId} and p.thread = ${supportActions.thread}
          and p.kind = 'reply' and p.created_at < ${supportActions.createdAt}), '-infinity'::timestamptz))`,
  investigations: sql<number | null>`case when ${supportActions.turnId} is null then null else (
    select count(*)::int from support_actions t
    where t.session_id = ${supportActions.sessionId} and t.turn_id = ${supportActions.turnId}
      and t.id <> ${supportActions.id}
      and (t.kind = 'diagnose' or (t.kind = 'operation' and t.tool in (${INVESTIGATION_TOOLS})))) end`,
});

export const caseLine = (r: CaseFigures & { room: string }) =>
  `${r.room}: ${r.internalPostingTurns} of ${r.internalTurns} turns internal events started posted (of ${r.turns}), ${r.toolCallsPerOutcomePost} investigations per outcome post, hedge or waiting share ${r.hedgeShare}, ${r.reuseHitsPerCase} reuse hits per case`;

export const caseFieldsOf = (
  r: Required<Pick<CaseRow, 'thread' | 'waiting' | 'internal' | 'investigations'>>,
) => ({
  thread: r.thread,
  waiting: r.waiting,
  internal: r.internal,
  investigations: r.investigations,
});

export async function readTurnCounts(
  since: Date,
  until: Date,
  projectId?: string,
): Promise<Map<string, TurnCounts>> {
  const rows = (await db.execute(sql`
    WITH batches AS (
      SELECT a.room_id, a.delivered_at AS at, bool_or(a.actor_kind = 'member') AS person
        FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
       WHERE a.kind = 'message_in' AND r.kind = 'support'
         AND a.output->>'path' IN ('start', 'send')
         AND a.delivered_at >= ${since.toISOString()}::timestamptz
         AND a.delivered_at < ${until.toISOString()}::timestamptz
         ${projectId ? sql`AND a.project_id = ${projectId}::uuid` : sql``}
       GROUP BY a.room_id, a.delivered_at
    ), spans AS (
      SELECT room_id, at, person, lead(at) OVER (PARTITION BY room_id ORDER BY at) AS next_at FROM batches
    )
    SELECT r.rid AS room, count(*)::int AS turns,
           (count(*) FILTER (WHERE NOT s.person))::int AS internal_turns,
           (count(*) FILTER (WHERE NOT s.person AND EXISTS (
             SELECT 1 FROM support_actions p
              WHERE p.room_id = s.room_id AND p.kind = 'reply' AND p.created_at >= s.at
                AND p.created_at < coalesce(s.next_at, ${until.toISOString()}::timestamptz))))::int AS internal_posting_turns
      FROM spans s JOIN support_rooms r ON r.id = s.room_id
     GROUP BY r.rid
  `)) as unknown as {
    room: string;
    turns: number;
    internal_turns: number;
    internal_posting_turns: number;
  }[];
  return new Map(
    rows.map((r) => [
      r.room,
      {
        turns: r.turns,
        internalTurns: r.internal_turns,
        internalPostingTurns: r.internal_posting_turns,
      },
    ]),
  );
}

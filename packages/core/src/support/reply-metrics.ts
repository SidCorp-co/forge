// A project's reply metrics line for the owner's daily review (ISS-1524): over the review's window,
// replies per message, how long a reply runs, the reply audit's findings by rule, and the looks taken
// before a claim of what a screen shows. It is computed from the rows core already holds, the reply
// rows' length and screen marks (`screen-claims.ts`) and the audit's verdicts, and reads no message
// text: a reply's length is measured in the database and only the number comes back.
//
// ISS-1534 (owner 2026-12-03) adds the per-room half: the images a screen answer carried, the most
// replies to one person in fifteen minutes, and the replies carrying a hedge, a ledger or version
// phrase, an escalation, or a decision with no recommendation. The phrases are matched in the database
// (`~*`) and only a yes or no comes back, so no message is read here. The owner's ruling of 2026-12-04
// (REQ-117) is that the character count is the wrong measure for a room reply: the rules below are
// computational (one post per matter per person turn, no internal text, no escalation, at most three
// decisions each with a recommendation, no burst over two in fifteen minutes), and a reply's length
// (median, p90, share over 600 characters) is a DIAGNOSTIC figure on the read, never a rule, a finding
// or a reopen. `barBreaches` names the room and the rule of each rule a room breaks. A breach is named,
// never refused: nothing here blocks a reply or a room.
//
// ISS-1535 (owner 2026-12-03, REQ-111 and REQ-112) adds the posting half, measured per room and named
// the same way: a post over the thread's budget (one post per thread per fifteen minutes unless the
// person wrote again), a correction posted as a new post where the agent's own post could have been
// edited, an ask carrying more than three decisions, and a master's or peer's words posted into a room
// the users read (agent-to-agent talk goes through the case door, never into their room).

import {
  SUPPORT_ASK_DECISIONS_MAX,
  SUPPORT_POST_BUDGET_MINUTES,
} from '@forge/contracts/support-edit';
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportReplyVerdicts } from '../db/schema-support-verdicts.js';
import { UNREACHABLE_PLACE_PATTERN } from '../messaging/internal-codes.js';
import { maxInWindow } from './reply-burst.js';
import { readCoordinationPosts } from './reply-coordination.js';
import { readUninvestigatedOutcomes } from './reply-investigation.js';
import { ledgerSql, questionSql } from './reply-ledger-sql.js';
import {
  DECISION_PATTERN,
  ESCALATION_PATTERN,
  FLOW_STEP_PATTERN,
  FLOW_STEPS_MIN,
  HEDGE_PATTERN,
  RECOMMENDATION_PATTERN,
} from './reply-patterns.js';
import { type TellRule, tellBreaches } from './reply-tell-bars.js';
import { readTellCounts, type TellCounts, tellRooms } from './reply-unposted-tells.js';

export { maxInWindow } from './reply-burst.js';
export {
  DECISION_PATTERN,
  decisionsIn,
  ESCALATION_PATTERN,
  isFlowAnswer,
  HEDGE_PATTERN,
  LEDGER_PATTERN,
  ledgerIn,
  RECOMMENDATION_PATTERN,
} from './reply-patterns.js';

export interface ReplyMetrics {
  /** Messages members wrote, and replies the room agents posted, in the window. */
  messages: number;
  replies: number;
  /** Reply length in characters: the median and the longest; zero with no reply. */
  medianLength: number;
  maxLength: number;
  /** Replies the audit judged, and its findings by rule (a rule counted once per reply). */
  audited: number;
  findingsByRule: Record<string, number>;
  /** Replies that said what a screen shows, and how many of those had a look taken in their turn. */
  screenClaims: number;
  looked: number;
  /** Each user room's own figures (ISS-1534); none where the caller counted none. */
  rooms: RoomReplyMetrics[];
}

const median = (xs: readonly number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2
    ? (s[mid] as number)
    : Math.round(((s[mid - 1] as number) + (s[mid] as number)) / 2);
};

/** The metrics from the counted rows: lengths and screen marks of replies, and the audit's failed lines per verdict. */
export function replyMetricsOf(input: {
  messages: number;
  replies: readonly { length: number; screen: { looks: readonly unknown[] } | null }[];
  verdicts: readonly { failed: readonly string[] }[];
  rooms?: readonly RoomReplyMetrics[];
}): ReplyMetrics {
  const lengths = input.replies.map((r) => r.length);
  const claims = input.replies.filter((r) => r.screen);
  const findingsByRule: Record<string, number> = {};
  for (const v of input.verdicts) {
    for (const rule of new Set(v.failed)) findingsByRule[rule] = (findingsByRule[rule] ?? 0) + 1;
  }
  return {
    messages: input.messages,
    replies: input.replies.length,
    medianLength: median(lengths),
    maxLength: lengths.length ? Math.max(...lengths) : 0,
    audited: input.verdicts.length,
    findingsByRule,
    screenClaims: claims.length,
    looked: claims.filter((r) => (r.screen?.looks.length ?? 0) > 0).length,
    rooms: [...(input.rooms ?? [])],
  };
}

/** The one line the review carries, in the facts' own words: the master reports it in its own. */
export function replyMetricsLine(m: ReplyMetrics): string {
  if (m.replies === 0 && m.messages === 0) return 'no room message or reply in the window';
  const per =
    m.messages === 0 ? 'no message' : `${(m.replies / m.messages).toFixed(2)} replies per message`;
  const rules = Object.entries(m.findingsByRule)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([rule, n]) => `${rule} ${n}`)
    .join(', ');
  const bars = barBreaches(m.rooms);
  const perRoom =
    m.rooms.length === 0
      ? ''
      : `; reply rules over ${m.rooms.length} user room(s): ${bars.length === 0 ? 'held' : breachLine(bars)}; reply length, a diagnostic and no rule: ${m.rooms.map((r) => `${r.room} median ${r.medianLength}, p90 ${r.p90Length}, ${r.overLong} of ${r.replies} over ${REPLY_BARS.longLength}`).join('; ')}`;
  return `${m.replies} replies to ${m.messages} messages (${per}); reply length median ${m.medianLength}, longest ${m.maxLength} characters; audit findings by rule over ${m.audited} audited replies: ${rules || 'none'}; screen claims ${m.screenClaims}, ${m.looked} with a look taken before${perRoom}`;
}

/** The project's metrics over `[since, until)`, read from its reply rows and audit verdicts. */
export async function readReplyMetrics(
  projectId: string,
  since: Date,
  until: Date,
): Promise<ReplyMetrics> {
  const window = (col: AnyPgColumn) => and(gte(col, since), lt(col, until));
  const [{ n: messages } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.projectId, projectId),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        window(supportActions.createdAt),
      ),
    );
  const replies = await db
    .select({
      length: sql<number>`coalesce(char_length(${supportActions.input}->>'text'), 0)::int`,
      screen: sql<{ looks: unknown[] } | null>`${supportActions.output}->'screen'`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.projectId, projectId),
        eq(supportActions.kind, 'reply'),
        window(supportActions.createdAt),
      ),
    );
  const verdicts = await db
    .select({ failed: supportReplyVerdicts.failed })
    .from(supportReplyVerdicts)
    .where(
      and(
        eq(supportReplyVerdicts.projectId, projectId),
        eq(supportReplyVerdicts.agent, 'room'),
        window(supportReplyVerdicts.auditedAt),
      ),
    );
  return replyMetricsOf({
    messages,
    replies,
    verdicts,
    rooms: await readRoomReplyMetrics(since, until, projectId),
  });
}

/** The line itself for a project's window: what the daily review's port hands on. */
export const replyMetricsLineOf = async (projectId: string, since: Date, until: Date) =>
  replyMetricsLine(await readReplyMetrics(projectId, since, until));

// ---------------------------------------------------------------------------------------------
// ISS-1534: per-room reply metrics and the bars the owner set (2026-12-03)
// ---------------------------------------------------------------------------------------------

/**
 * The rules the owner set (2026-12-04), as figures. Length is no rule: `longLength` only marks which
 * replies the diagnostic share counts.
 */
export const REPLY_BARS = {
  /** The length a reply counts as long at, for the diagnostic share over it; never a bar. */
  longLength: 600,
  /** Replies to one person inside `burstMinutes`, at most. */
  burst: 2,
  burstMinutes: 15,
  /** ISS-1535: a thread takes one post per this many minutes unless the person wrote again, and an ask holds at most this many decisions. */
  postBudgetMinutes: SUPPORT_POST_BUDGET_MINUTES,
  askDecisions: SUPPORT_ASK_DECISIONS_MAX,
} as const;

/** One real reply as the rows hold it: its room, who it answered, when, and counts. Never its words. */
export interface ReplyRow {
  room: string;
  /** The person it answered (the latest member message before it in its thread), or its thread where none is known. */
  asker: string;
  /** The message it answered: a burst is replies to ONE message (ISS-1534); the asker where none is known. */
  question?: string;
  at: Date;
  length: number;
  images: number;
  /** The reply said what a screen shows. */
  screen: boolean;
  /** The reply walks through a flow: three numbered steps or more (`isFlowAnswer`). */
  flow: boolean;
  hedge: boolean;
  ledger: boolean;
  /** A post inside the thread's posting budget of the agent's previous post, with no message of the person between (ISS-1535). */
  overBudget: boolean;
  /** The reply words a correction of an earlier post: it is a new post where it could have edited that one (ISS-1535). */
  correction: boolean;
  /** The decisions the reply asks of a person: its question marks (`decisionsIn`). */
  decisions: number;
  /** The recommendation marks it carries (`RECOMMENDATION_PATTERN`): a decision needs one each. */
  recommendations: number;
  /** The reply tells the person the matter was handed up or on (`ESCALATION_PATTERN`). */
  escalation: boolean;
  /** The reply names a box path, a file link or a localhost link (`UNREACHABLE_PLACE_PATTERN`): a place nobody in a room can open (ISS-1567). */
  place: boolean;
}

export interface RoomReplyMetrics {
  room: string;
  replies: number;
  /** Length, a DIAGNOSTIC only (owner 2026-12-04): read, shown and never a rule, a finding or a reopen. */
  medianLength: number;
  p90Length: number;
  overLong: number;
  shareOverLong: number;
  /** Replies that said what a screen shows, and how many of those carried a picture. */
  screenAnswers: number;
  screenAnswersWithImage: number;
  images: number;
  /** Replies that walk through a flow (numbered steps), and how many of those carried a picture (ISS-1534). */
  flowAnswers: number;
  flowAnswersWithImage: number;
  /** The most reply posts to one message of a person, whenever they came: one is the rule (ISS-1535, one post per message, a later word edits it). */
  maxPostsPerMessage: number;
  /** The most replies to one message of a person inside any `REPLY_BARS.burstMinutes`. */
  maxBurst: number;
  hedged: number;
  ledgered: number;
  /** Posts over the thread's posting budget, corrections posted as new posts, asks over the decision limit (ISS-1535). */
  overBudget: number;
  correctionPosts: number;
  askOverLimit: number;
  /** Asks of a person with fewer recommendations than decisions, and replies that escalate in a users' room (ISS-1534). */
  askWithoutRecommendation: number;
  escalationPosts: number;
  /** Posts naming a box path, a file link or a localhost link, which no reader can open (ISS-1567): none is allowed. */
  placePosts: number;
  /** A master's words posted into this room, which the users read (ISS-1535): none is allowed. */
  coordinationPosts: number;
  /** Outcome posts with no tool-backed investigation in their turn (ISS-1535, `reply-investigation.ts`). */
  uninvestigatedOutcomes: number;
  /** A master's hand-over the bot's turn ended with no post for (ISS-1585, `tell-outcome.ts`): none is allowed. */
  unpostedTells: number;
  editedTells: number;
  /** A hand-over only an edit answered, and an edit of a post past the taught window (ISS-1588): none is allowed. */
  lateEdits: number;
}

/** The p-th percentile (nearest rank) of the lengths; zero with none. */
const percentile = (xs: readonly number[], p: number): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] as number;
};

/** Each room's metrics from its reply rows, rooms in the order their names sort. */
export function roomReplyMetricsOf(
  rows: readonly ReplyRow[],
  coordination: ReadonlyMap<string, number> = new Map(),
  uninvestigated: ReadonlyMap<string, number> = new Map(),
  tells: TellCounts = { unposted: new Map(), edited: new Map(), late: new Map() },
): RoomReplyMetrics[] {
  const byRoom = new Map<string, ReplyRow[]>();
  for (const r of rows) byRoom.set(r.room, [...(byRoom.get(r.room) ?? []), r]);
  // a room whose only trace is a master's post in it is counted too: that post is the breach
  for (const room of [...coordination.keys(), ...tellRooms(tells)]) {
    if (!byRoom.has(room)) byRoom.set(room, []);
  }
  return [...byRoom]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([room, rs]) => {
      const lengths = rs.map((r) => r.length);
      const overLong = rs.filter((r) => r.length > REPLY_BARS.longLength).length;
      const coordinationPosts = coordination.get(room) ?? 0;
      const screens = rs.filter((r) => r.screen);
      const byPerson = new Map<string, Date[]>();
      for (const r of rs) {
        const key = r.question ?? r.asker;
        byPerson.set(key, [...(byPerson.get(key) ?? []), r.at]);
      }
      const perMessage = new Map<string, number>();
      for (const r of rs)
        if (r.question) perMessage.set(r.question, (perMessage.get(r.question) ?? 0) + 1);
      return {
        room,
        replies: rs.length,
        medianLength: median(lengths),
        p90Length: percentile(lengths, 0.9),
        overLong,
        shareOverLong: rs.length === 0 ? 0 : overLong / rs.length,
        screenAnswers: screens.length,
        screenAnswersWithImage: screens.filter((r) => r.images > 0).length,
        images: rs.reduce((n, r) => n + r.images, 0),
        flowAnswers: rs.filter((r) => r.flow).length,
        flowAnswersWithImage: rs.filter((r) => r.flow && r.images > 0).length,
        maxPostsPerMessage: Math.max(0, ...perMessage.values()),
        maxBurst: Math.max(
          0,
          ...[...byPerson.values()].map((ts) => maxInWindow(ts, REPLY_BARS.burstMinutes)),
        ),
        hedged: rs.filter((r) => r.hedge).length,
        ledgered: rs.filter((r) => r.ledger).length,
        overBudget: rs.filter((r) => r.overBudget).length,
        correctionPosts: rs.filter((r) => r.correction).length,
        askOverLimit: rs.filter((r) => r.decisions > REPLY_BARS.askDecisions).length,
        askWithoutRecommendation: rs.filter(
          (r) => r.decisions > 0 && r.recommendations < r.decisions,
        ).length,
        escalationPosts: rs.filter((r) => r.escalation).length,
        placePosts: rs.filter((r) => r.place).length,
        coordinationPosts,
        uninvestigatedOutcomes: uninvestigated.get(room) ?? 0,
        unpostedTells: tells.unposted.get(room) ?? 0,
        editedTells: tells.edited.get(room) ?? 0,
        lateEdits: tells.late.get(room) ?? 0,
      };
    });
}

/** A bar a room breaks: its room, the rule, and the figure against the bar. */
export interface BarBreach {
  room: string;
  rule:
    | 'ledger_text'
    | 'burst'
    | 'over_budget'
    | 'post_per_message'
    | 'correction_post'
    | 'ask_decisions'
    | 'ask_recommendation'
    | 'escalation_post'
    | 'unreachable_place'
    | 'coordination_post'
    | 'no_investigation'
    | TellRule;
  detail: string;
}

/**
 * The rules each room breaks, named by room and rule; a room that breaks none is left out. A reply's
 * length is no rule here: it is read as a diagnostic (`RoomReplyMetrics.medianLength`, `p90Length`,
 * `shareOverLong`) and never named.
 */
export function barBreaches(rooms: readonly RoomReplyMetrics[]): BarBreach[] {
  const out: BarBreach[] = [];
  for (const m of rooms) {
    if (m.ledgered > 0) {
      out.push({
        room: m.room,
        rule: 'ledger_text',
        detail: `${m.ledgered} of ${m.replies} replies carry ledger or version text, the bar is none`,
      });
    }
    if (m.maxBurst > REPLY_BARS.burst) {
      out.push({
        room: m.room,
        rule: 'burst',
        detail: `${m.maxBurst} replies to one person in ${REPLY_BARS.burstMinutes} minutes, the bar is ${REPLY_BARS.burst}`,
      });
    }
    if (m.maxPostsPerMessage > 1) {
      out.push({
        room: m.room,
        rule: 'post_per_message',
        detail: `${m.maxPostsPerMessage} posts answered one message of a person, the bar is one: a later word edits that post (support.edit)`,
      });
    }
    if (m.overBudget > 0) {
      out.push({
        room: m.room,
        rule: 'over_budget',
        detail: `${m.overBudget} of ${m.replies} posts came inside ${REPLY_BARS.postBudgetMinutes} minutes of the agent's last post in the thread with nothing written by the person between, the bar is none`,
      });
    }
    if (m.correctionPosts > 0) {
      out.push({
        room: m.room,
        rule: 'correction_post',
        detail: `${m.correctionPosts} of ${m.replies} posts correct an earlier post as a new post, where the agent edits its own post (support.edit), the bar is none`,
      });
    }
    if (m.askOverLimit > 0) {
      out.push({
        room: m.room,
        rule: 'ask_decisions',
        detail: `${m.askOverLimit} of ${m.replies} posts ask a person more than ${REPLY_BARS.askDecisions} decisions, the bar is ${REPLY_BARS.askDecisions}`,
      });
    }
    if (m.askWithoutRecommendation > 0) {
      out.push({
        room: m.room,
        rule: 'ask_recommendation',
        detail: `${m.askWithoutRecommendation} of ${m.replies} posts ask a person a decision with no recommendation beside it, the bar is a recommendation for each decision`,
      });
    }
    if (m.escalationPosts > 0) {
      out.push({
        room: m.room,
        rule: 'escalation_post',
        detail: `${m.escalationPosts} of ${m.replies} posts tell a person the matter was escalated, in a room the users read, which takes none: escalation goes through the case door`,
      });
    }
    if (m.placePosts > 0) {
      out.push({
        room: m.room,
        rule: 'unreachable_place',
        detail: `${m.placePosts} of ${m.replies} posts name a box path, a file:// link or a localhost link, which no reader of the room can open: the record's web link is the way on`,
      });
    }
    if (m.coordinationPosts > 0) {
      out.push({
        room: m.room,
        rule: 'coordination_post',
        detail: `${m.coordinationPosts} post(s) of coordination talk in a room the users read, which takes none: coordination goes through the case door`,
      });
    }
    if (m.uninvestigatedOutcomes > 0) {
      out.push({
        room: m.room,
        rule: 'no_investigation',
        detail: `${m.uninvestigatedOutcomes} of ${m.replies} outcome posts stood with no look, read, ask or answer behind them in their turn, the bar is none`,
      });
    }
    out.push(...tellBreaches(m));
  }
  return out;
}

/** The breaches as one sentence of a release record: each room and rule, in the words the row keeps. */
export const breachLine = (breaches: readonly BarBreach[]): string =>
  breaches.map((b) => `room ${b.room}, rule ${b.rule}: ${b.detail}`).join('; ');

/** The rooms the users read: a support group and a channel agent's group, never an operations room. */
const USER_ROOM_KINDS = ['support', 'agent'] as const;

/**
 * Every user room's reply rows over `[since, until)`, counted in the database: the length, the pictures
 * posted, whether the reply said what a screen shows, whether it carries a hedge or a ledger phrase,
 * and the member it answered. Only these come back; no reply's words do. `projectId` narrows to one
 * project's rooms; none reads every project's (the room agent is one code for all of them).
 */
export async function readReplyRows(
  since: Date,
  until: Date,
  projectId?: string,
): Promise<ReplyRow[]> {
  const rows = await db
    .select({
      room: supportRooms.rid,
      thread: supportActions.thread,
      at: supportActions.createdAt,
      length: sql<number>`coalesce(char_length(${supportActions.input}->>'text'), 0)::int`,
      images: sql<number>`(case when jsonb_typeof(${supportActions.input}->'shots') = 'array' then jsonb_array_length(${supportActions.input}->'shots') else 0 end)::int`,
      screen: sql<boolean>`(${supportActions.output}->'screen') is not null`,
      flow: sql<boolean>`(select count(*) from regexp_matches(coalesce(${supportActions.input}->>'text', ''), ${FLOW_STEP_PATTERN}, 'g')) >= ${FLOW_STEPS_MIN}`,
      hedge: sql<boolean>`coalesce(${supportActions.input}->>'text', '') ~* ${HEDGE_PATTERN}`,
      ledger: ledgerSql(),
      asker: sql<string | null>`(
        select m.actor_key from support_actions m
        where m.room_id = ${supportActions.roomId} and m.thread = ${supportActions.thread}
          and m.kind = 'message_in' and m.actor_kind = 'member'
          and m.created_at <= ${supportActions.createdAt}
        order by m.created_at desc limit 1)`,
      question: questionSql(),
      // ISS-1535: a post inside the budget of the agent's previous post in its thread, no message of the person between
      overBudget: sql<boolean>`exists (
        select 1 from support_actions p
        where p.room_id = ${supportActions.roomId} and p.thread = ${supportActions.thread}
          and p.kind = 'reply' and p.created_at < ${supportActions.createdAt}
          and p.created_at >= ${supportActions.createdAt} - ${REPLY_BARS.postBudgetMinutes} * interval '1 minute'
          and not exists (
            select 1 from support_actions w
            where w.room_id = p.room_id and w.thread = p.thread
              and w.kind = 'message_in' and w.actor_kind = 'member'
              and w.created_at > p.created_at and w.created_at <= ${supportActions.createdAt}))`,
      correction: sql<boolean>`(${supportActions.output}->'correction') is not null`,
      decisions: sql<number>`(select count(*)::int from regexp_matches(coalesce(${supportActions.input}->>'text', ''), ${DECISION_PATTERN}, 'g'))`,
      recommendations: sql<number>`(select count(*)::int from regexp_matches(coalesce(${supportActions.input}->>'text', ''), ${RECOMMENDATION_PATTERN}, 'gi'))`,
      escalation: sql<boolean>`coalesce(${supportActions.input}->>'text', '') ~* ${ESCALATION_PATTERN}`,
      place: sql<boolean>`coalesce(${supportActions.input}->>'text', '') ~* ${UNREACHABLE_PLACE_PATTERN}`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'reply'),
        inArray(supportRooms.kind, [...USER_ROOM_KINDS]),
        gte(supportActions.createdAt, since),
        lt(supportActions.createdAt, until),
        ...(projectId ? [eq(supportActions.projectId, projectId)] : []),
      ),
    );
  return rows.map((r) => ({
    room: r.room,
    asker: r.asker ?? `thread:${r.thread}`,
    ...(r.question ? { question: r.question } : {}),
    at: r.at,
    length: r.length,
    images: r.images,
    screen: r.screen,
    flow: r.flow,
    hedge: r.hedge,
    ledger: r.ledger,
    overBudget: r.overBudget,
    correction: r.correction,
    decisions: r.decisions,
    recommendations: r.recommendations,
    escalation: r.escalation,
    place: r.place,
  }));
}

/** Each user room's metrics over `[since, until)`. */
export async function readRoomReplyMetrics(
  since: Date,
  until: Date,
  projectId?: string,
): Promise<RoomReplyMetrics[]> {
  return roomReplyMetricsOf(
    await readReplyRows(since, until, projectId),
    await readCoordinationPosts(since, until, projectId),
    await readUninvestigatedOutcomes(since, until, projectId, DECISION_PATTERN),
    await readTellCounts(since, until, projectId),
  );
}

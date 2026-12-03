// A project's reply metrics line for the owner's daily review (ISS-1524): over the review's window,
// replies per message, how long a reply runs, the reply audit's findings by rule, and the looks taken
// before a claim of what a screen shows. It is computed from the rows core already holds, the reply
// rows' length and screen marks (`screen-claims.ts`) and the audit's verdicts, and reads no message
// text: a reply's length is measured in the database and only the number comes back.
//
// ISS-1534 (owner 2026-12-03) adds the per-room half: each room's reply length (median and p90), the
// share over 600 characters, the images a screen answer carried, the most replies to one person in
// fifteen minutes, and the replies carrying a hedge or a ledger or version phrase. The phrases are
// matched in the database (`~*`) and only a yes or no comes back, so no message is read here. The bars
// the owner set are named below; `barBreaches` names the room and the rule of each one a room breaks.
// A breach is named, never refused: nothing here blocks a reply or a room.

import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportReplyVerdicts } from '../db/schema-support-verdicts.js';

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
      : `; reply bars over ${m.rooms.length} user room(s): ${bars.length === 0 ? 'held' : breachLine(bars)}`;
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
 * The phrases of a reply that opens on where it read, not on the outcome: the record the agent read, the
 * moment it read, a release's number (`0.14.0`, `v2.3`) or the release ledger. One source, read by
 * JavaScript and by Postgres alike (ARE: no word-boundary escapes, no lookaround), so the database counts
 * a reply and a test counts a planted one with the same words.
 */
export const LEDGER_PATTERN = [
  'theo\\s+bản\\s+ghi', // i18n-allow: the Vietnamese phrasing being counted
  'bản\\s+ghi\\s+em\\s+đọc', // i18n-allow: the Vietnamese phrasing being counted
  'em\\s+đã\\s+ghi\\s+nhận', // i18n-allow: the Vietnamese phrasing being counted
  'according\\s+to\\s+the\\s+records?',
  'as\\s+of\\s+[0-9]{1,2}:[0-9]{2}',
  'lúc\\s+[0-9]{1,2}:[0-9]{2}', // i18n-allow: the Vietnamese phrasing being counted
  '[0-9]+\\.[0-9]+\\.[0-9]+',
  'v[0-9]+\\.[0-9]+',
  'phiên\\s+bản\\s+[0-9]', // i18n-allow: the Vietnamese phrasing being counted
  'release\\s+ledger',
  'sổ\\s+release', // i18n-allow: the Vietnamese phrasing being counted
].join('|');

/** A doubt about what the agent did not check, open or see: the line that is said once, last, and only where it changes what a person must do. */
export const HEDGE_PATTERN = [
  'chưa\\s+(?:kiểm|xem|mở|xác\\s+nhận)', // i18n-allow: the Vietnamese phrasing being counted
  'không\\s+(?:kiểm|xem|mở)\\s+được', // i18n-allow: the Vietnamese phrasing being counted
  '(?:have|has|did|do)\\s*(?:not|n.t)\\s+(?:yet\\s+)?(?:checked?|looked|opened|seen|confirmed)',
  'not\\s+(?:yet\\s+)?(?:checked|confirmed|verified)',
].join('|');

/** The bars: the owner's own, from the issue's criteria. */
export const REPLY_BARS = {
  /** Median reply length in a room, in characters, at most. */
  medianLength: 250,
  /** The share of a room's replies over `longLength`, at most. */
  shareOverLong: 0.05,
  longLength: 600,
  /** Replies to one person inside `burstMinutes`, at most. */
  burst: 2,
  burstMinutes: 15,
  /** A room with fewer replies than this is counted but breaks no length bar: a median of two is no median. */
  lengthFloor: 5,
} as const;

/** One real reply as the rows hold it: its room, who it answered, when, and counts. Never its words. */
export interface ReplyRow {
  room: string;
  /** The person it answered (the latest member message before it in its thread), or its thread where none is known. */
  asker: string;
  at: Date;
  length: number;
  images: number;
  /** The reply said what a screen shows. */
  screen: boolean;
  hedge: boolean;
  ledger: boolean;
}

export interface RoomReplyMetrics {
  room: string;
  replies: number;
  medianLength: number;
  p90Length: number;
  overLong: number;
  shareOverLong: number;
  /** Replies that said what a screen shows, and how many of those carried a picture. */
  screenAnswers: number;
  screenAnswersWithImage: number;
  images: number;
  /** The most replies to one person inside any `REPLY_BARS.burstMinutes`. */
  maxBurst: number;
  hedged: number;
  ledgered: number;
}

/** The p-th percentile (nearest rank) of the lengths; zero with none. */
const percentile = (xs: readonly number[], p: number): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] as number;
};

/** The most replies to one person inside any window of `minutes`: sorted times, a sliding window. */
export function maxInWindow(times: readonly Date[], minutes: number): number {
  const t = times.map((d) => d.getTime()).sort((a, b) => a - b);
  const span = minutes * 60_000;
  let best = 0;
  for (let i = 0, j = 0; i < t.length; i += 1) {
    while ((t[i] as number) - (t[j] as number) > span) j += 1;
    best = Math.max(best, i - j + 1);
  }
  return best;
}

/** Each room's metrics from its reply rows, rooms in the order their names sort. */
export function roomReplyMetricsOf(rows: readonly ReplyRow[]): RoomReplyMetrics[] {
  const byRoom = new Map<string, ReplyRow[]>();
  for (const r of rows) byRoom.set(r.room, [...(byRoom.get(r.room) ?? []), r]);
  return [...byRoom]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([room, rs]) => {
      const lengths = rs.map((r) => r.length);
      const overLong = rs.filter((r) => r.length > REPLY_BARS.longLength).length;
      const screens = rs.filter((r) => r.screen);
      const byPerson = new Map<string, Date[]>();
      for (const r of rs) byPerson.set(r.asker, [...(byPerson.get(r.asker) ?? []), r.at]);
      return {
        room,
        replies: rs.length,
        medianLength: median(lengths),
        p90Length: percentile(lengths, 0.9),
        overLong,
        shareOverLong: overLong / rs.length,
        screenAnswers: screens.length,
        screenAnswersWithImage: screens.filter((r) => r.images > 0).length,
        images: rs.reduce((n, r) => n + r.images, 0),
        maxBurst: Math.max(
          ...[...byPerson.values()].map((ts) => maxInWindow(ts, REPLY_BARS.burstMinutes)),
        ),
        hedged: rs.filter((r) => r.hedge).length,
        ledgered: rs.filter((r) => r.ledger).length,
      };
    });
}

/** A bar a room breaks: its room, the rule, and the figure against the bar. */
export interface BarBreach {
  room: string;
  rule: 'median_length' | 'over_long' | 'ledger_text' | 'burst';
  detail: string;
}

/** The bars each room breaks, named by room and rule; a room that breaks none is left out. */
export function barBreaches(rooms: readonly RoomReplyMetrics[]): BarBreach[] {
  const out: BarBreach[] = [];
  for (const m of rooms) {
    const enough = m.replies >= REPLY_BARS.lengthFloor;
    if (enough && m.medianLength > REPLY_BARS.medianLength) {
      out.push({
        room: m.room,
        rule: 'median_length',
        detail: `median ${m.medianLength} characters over ${m.replies} replies, the bar is ${REPLY_BARS.medianLength}`,
      });
    }
    if (enough && m.shareOverLong > REPLY_BARS.shareOverLong) {
      out.push({
        room: m.room,
        rule: 'over_long',
        detail: `${m.overLong} of ${m.replies} replies over ${REPLY_BARS.longLength} characters, the bar is ${REPLY_BARS.shareOverLong * 100}%`,
      });
    }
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
      hedge: sql<boolean>`coalesce(${supportActions.input}->>'text', '') ~* ${HEDGE_PATTERN}`,
      ledger: sql<boolean>`coalesce(${supportActions.input}->>'text', '') ~* ${LEDGER_PATTERN}`,
      asker: sql<string | null>`(
        select m.actor_key from support_actions m
        where m.room_id = ${supportActions.roomId} and m.thread = ${supportActions.thread}
          and m.kind = 'message_in' and m.actor_kind = 'member'
          and m.created_at <= ${supportActions.createdAt}
        order by m.created_at desc limit 1)`,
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
    at: r.at,
    length: r.length,
    images: r.images,
    screen: r.screen,
    hedge: r.hedge,
    ledger: r.ledger,
  }));
}

/** Each user room's metrics over `[since, until)`. */
export async function readRoomReplyMetrics(
  since: Date,
  until: Date,
  projectId?: string,
): Promise<RoomReplyMetrics[]> {
  return roomReplyMetricsOf(await readReplyRows(since, until, projectId));
}

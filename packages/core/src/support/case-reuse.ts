// Reuse before reasoning (ISS-1535 part C; owner 2026-12-03, case-based reasoning): what the room agent
// settled before is handed to a new case first, answering from it is the default, and the hand-overs are
// counted. This file holds what the three existing stores (kept `case-*` summaries, the channel's common
// issues, the owner's `precedent-*` rules) share and does not own a store of its own: a hand-over is one
// `operation` row of the room's action log, read back by `reuseHitsPerCase`. Core hands over, counts and
// writes nothing for the agent; the weekly consolidation is the steward's, taught by
// `CASE_CONSOLIDATION_BRIEF` and shown the groups `caseDuplicateGroups` names.

import { and, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { titleWords } from './room-read-words.js';
import { insertAction, type RoomRow } from './store.js';
import { TOP_LEVEL } from './thread.js';

/** The `tool` of the row that records a settled record handed into a turn. */
export const CASE_REUSE_TOOL = 'case_reuse';

/** Which store a handed record came from. */
export type ReuseSource = 'case' | 'common_issue' | 'precedent';

export interface ReuseOffer {
  /** The record's own name: a knowledge slug, or the common issue's question. */
  record: string;
  source: ReuseSource;
}

/** Words of three letters or more, lower-cased, as the overlap reads them (Vietnamese words are short). */
export function wordsOf(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 400));
}

const OVERLAP_MIN_WORDS = 2;
const OVERLAP_MIN_SHARE = 0.4;

/**
 * The common issues whose question the person's words repeat: at least two of its words, and two in
 * five of them. Ranked by the words shared; `max` of them. The find door ranks knowledge; a common
 * issue is a short Q and A the channel holds, so its match is read here by the same words.
 */
export function matchCommonIssues<T extends { question: string }>(
  issues: readonly T[],
  text: string,
  max: number,
): T[] {
  const said = wordsOf(text);
  const scored = issues.flatMap((i) => {
    const q = wordsOf(i.question);
    if (q.size === 0) return [];
    const shared = [...q].filter((w) => said.has(w)).length;
    return shared >= OVERLAP_MIN_WORDS && shared / q.size >= OVERLAP_MIN_SHARE
      ? [{ i, shared }]
      : [];
  });
  return scored
    .sort((a, b) => b.shared - a.shared)
    .slice(0, max)
    .map((s) => s.i);
}

/**
 * Count each record handed to a turn as a reuse hit of the room's project. Never throws into the
 * turn: a count that failed is logged and the turn goes on without it.
 */
export async function recordCaseReuse(
  room: Pick<RoomRow, 'id' | 'projectId'>,
  offers: readonly ReuseOffer[],
): Promise<void> {
  try {
    for (const o of offers) {
      await insertAction({
        roomId: room.id,
        projectId: room.projectId,
        conversationId: null,
        thread: TOP_LEVEL,
        kind: 'operation',
        actorKind: 'core',
        tool: CASE_REUSE_TOOL,
        input: { record: o.record, source: o.source },
      });
    }
  } catch (err) {
    logger.warn({ err, roomId: room.id }, 'support: a case reuse hit was not counted');
  }
}

export interface ReuseHits {
  record: string;
  source: ReuseSource;
  /** Turns the record was handed into. */
  hits: number;
  /** The rooms those turns were in. */
  rooms: number;
}

/**
 * Reuse hits per case record since `since`, the most reused first: the figure the reply metrics read
 * (ISS-1534 `reply-metrics.ts` calls this; it never reads the action log itself for it).
 */
export async function reuseHitsPerCase(projectId: string, since: Date): Promise<ReuseHits[]> {
  const record = sql<string>`${supportActions.input}->>'record'`;
  const source = sql<ReuseSource>`${supportActions.input}->>'source'`;
  const rows = await db
    .select({
      record,
      source,
      hits: sql<number>`count(*)::int`,
      rooms: sql<number>`count(distinct ${supportActions.roomId})::int`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.projectId, projectId),
        eq(supportActions.kind, 'operation'),
        eq(supportActions.tool, CASE_REUSE_TOOL),
        gte(supportActions.createdAt, since),
      ),
    )
    .groupBy(record, source)
    .orderBy(sql`count(*) desc`);
  return rows;
}

export interface CaseRecordRef {
  slug: string;
  title: string;
  scope: string | null;
}

const DUPLICATE_SHARE = 0.6;

/**
 * Groups of kept `case-*` records that say the same thing (a share of 3 in 5 of their title and scope
 * words, by the smaller): the steward's weekly material. A group of one is no group.
 */
export function caseDuplicateGroups(records: readonly CaseRecordRef[]): CaseRecordRef[][] {
  const words = records.map((r) => wordsOf(`${titleWords(r.title, 'knowledge')} ${r.scope ?? ''}`));
  const seen = new Set<number>();
  const groups: CaseRecordRef[][] = [];
  records.forEach((r, i) => {
    if (seen.has(i)) return;
    const group = [r];
    for (let j = i + 1; j < records.length; j++) {
      if (seen.has(j)) continue;
      const a = words[i] as Set<string>;
      const b = words[j] as Set<string>;
      const small = Math.min(a.size, b.size);
      if (small === 0) continue;
      if ([...a].filter((w) => b.has(w)).length / small >= DUPLICATE_SHARE) {
        group.push(records[j] as CaseRecordRef);
        seen.add(j);
      }
    }
    if (group.length > 1) groups.push(group);
  });
  return groups;
}

/**
 * What the steward is told for its weekly pass over the room agent's kept cases: the text of a `prompt`
 * schedule, never a step core takes. It merges by the doors it already has and decides nothing for the
 * agent.
 */
export const CASE_CONSOLIDATION_BRIEF =
  'Weekly: consolidate the room agent’s kept cases. List the project’s knowledge entries whose slug starts `case-` and group the ones that settle the same problem. Rewrite each group as the one entry that holds the problem, cause, fix and steps, keeping the one that carries the `[reusable:` line and its scope and recheck date, then delete the twins; never add a mark you did not see, and never touch a `precedent-` rule, which is the owner’s. An entry with no mark that nothing confirmed in a month is deleted. Say what you merged in one line.';

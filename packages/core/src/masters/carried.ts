/**
 * What the master's previous session was carrying when its pane rotated (ISS-1777). A placement is a
 * fresh session that reads its brief from Forge's records (`verdict.ts:resumeOf`), so two things the
 * old pane held reached no one: the project's critical or high work already under way, which is no
 * longer admissible and so no line of the brief named, and a message addressed to the old session that
 * it never applied. Both are read from the records here and named at the head of the new session's
 * brief, before the order for the pass. Nothing is written, nothing is counted as owed and no wake
 * moves: the line is a hand-over, not a new duty (VISION: kernel-hard-policy-soft). An urgent issue
 * its own decision holds on a condition Forge reads that has not happened is counted, never named:
 * nothing is carried on while it stands, and the wake comes when it happens (ISS-2343).
 */

import type { MasterWork } from '@forge/contracts/master-verdict';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { terminalAgentSessionStatuses } from '../db/schema.js';
import { URGENT_PRIORITIES } from '../devices/index.js';
import { activeIssuePrefix, reasonedDecisionsOn } from '../issues/index.js';
import { heldByDecision } from '../lib/held-by-decision.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { agrees } from '../lib/plural.js';
import { waitsOnEvent, watchEvents } from './hold-watch.js';
import { type IssueHold, mastersPorts } from './ports.js';

/** How many of each a brief names by itself; the rest are counted, never dropped in silence. */
const NAMED = 5;
/** How long after its session ended a message the old pane never applied is still handed over. */
export const CARRY_MESSAGES_HOURS = 24;
const BODY_MAX = 400;

export interface CarriedUrgent {
  issueId: string;
  key: string;
  status: string;
  priority: string;
  /** ISO 8601: when the issue last moved. */
  since: string;
}

export interface CarriedMessage {
  /** The session it was addressed to, now ended. */
  sessionId: string;
  kind: string;
  body: string;
  at: string;
}

export interface Carried {
  urgent: CarriedUrgent[];
  /** The urgent issues under way left out: each held by its own decision on a condition Forge reads that has not happened. */
  held: number;
  messages: CarriedMessage[];
}

const rowsOf = <T>(r: unknown) => [...(r as Iterable<T>)];

/** The project's urgent work under way, and the messages its ended master sessions never applied. */
export async function readCarried(projectId: string, now: Date = new Date()): Promise<Carried> {
  const urgentList = sql.join(
    [...URGENT_PRIORITIES].map((p) => sql`${p}`),
    sql`, `,
  );
  const ended = sql.join(
    terminalAgentSessionStatuses.map((v) => sql`${v}`),
    sql`, `,
  );
  const [issues, inbox] = await Promise.all([
    db.execute(sql`
      SELECT i.id, i.iss_seq, i.status, i.priority, i.updated_at,
             (SELECT max(k.created_at) FROM kernel_transitions k
               WHERE k.entity = 'issue' AND k.entity_id = i.id AND k.to_status = i.status) AS entered_at
        FROM issues i
       WHERE i.project_id = ${projectId}::uuid
         AND i.status IN ('in_progress', 'awaiting_release')
         AND i.priority IN (${urgentList})
       ORDER BY CASE i.priority WHEN 'critical' THEN 0 ELSE 1 END, i.updated_at, i.id
    `),
    db.execute(sql`
      SELECT m.agent_session_id, m.kind, m.body, m.send_requested_at
        FROM session_inbox m
        JOIN agent_sessions s ON s.id = m.agent_session_id
       WHERE s.project_id = ${projectId}::uuid
         AND s.kind = 'master'
         AND s.status IN (${ended})
         AND s.updated_at > ${now.toISOString()}::timestamptz - make_interval(hours => ${CARRY_MESSAGES_HOURS})
         AND m.applied_at IS NULL
         AND m.body IS NOT NULL
         AND m.kind IN ('inject', 'answer', 'work')
       ORDER BY m.send_requested_at, m.id
    `),
  ]);
  const issueRows = rowsOf<{
    id: string;
    iss_seq: number;
    status: string;
    priority: string;
    updated_at: Date | string;
    entered_at: Date | string | null;
  }>(issues);
  const [prefix, held] = await Promise.all([
    issueRows.length > 0 ? activeIssuePrefix(projectId) : null,
    heldOnEvents(projectId, issueRows, now),
  ]);
  const under = issueRows.filter((r) => !held.has(r.id));
  return {
    held: issueRows.length - under.length,
    urgent: under.map((r) => ({
      issueId: r.id,
      key: formatIssueRef(prefix, r.iss_seq),
      status: r.status,
      priority: r.priority,
      since: new Date(r.updated_at).toISOString(),
    })),
    messages: rowsOf<{
      agent_session_id: string;
      kind: string;
      body: string;
      send_requested_at: Date | string;
    }>(inbox).map((r) => ({
      sessionId: r.agent_session_id,
      kind: r.kind,
      body: r.body,
      at: new Date(r.send_requested_at).toISOString(),
    })),
  };
}

const EVER = new Date(0);

/**
 * The issues whose newest decision, recorded since they entered their status, holds them on a condition
 * naming what Forge reads (`hold-watch.ts:watchEvents`) none of which has happened yet. A dated hold, or
 * one Forge cannot read, is still carried: no wake comes for it by itself.
 */
async function heldOnEvents(
  projectId: string,
  rows: readonly { id: string; entered_at: Date | string | null }[],
  now: Date,
): Promise<Set<string>> {
  if (rows.length === 0) return new Set();
  const newest = new Map<string, Awaited<ReturnType<typeof reasonedDecisionsOn>>[number]>();
  for (const d of await reasonedDecisionsOn(rows.map((r) => r.id))) {
    if (!newest.has(d.issueId)) newest.set(d.issueId, d);
  }
  const holds = new Map<string, IssueHold>();
  for (const r of rows) {
    const d = newest.get(r.id);
    const since = r.entered_at ? new Date(r.entered_at) : EVER;
    if (!d?.condition || d.until || !heldByDecision(d, since, now)) continue;
    holds.set(r.id, {
      decision: d.decision,
      why: d.why,
      until: null,
      condition: d.condition,
      by: null,
    });
  }
  if (holds.size === 0) return new Set();
  const watched = await watchEvents(mastersPorts(), projectId, {
    heldIssues: new Set(holds.keys()),
    holds,
  });
  return new Set(
    [...watched.heldIssues].filter((id) => {
      const hold = watched.holds.get(id);
      return hold !== undefined && waitsOnEvent({ hold });
    }),
  );
}

const clip = (s: string) => (s.length > BODY_MAX ? `${s.slice(0, BODY_MAX)}…` : s);

/**
 * The sentence that heads a fresh session's brief: the urgent work already under way, then what the
 * old pane was told and never read. Empty where there is neither.
 */
export function carriedLine(c: Carried): string {
  let line = '';
  if (c.urgent.length > 0) {
    const named = c.urgent
      .slice(0, NAMED)
      .map((u) => `${u.key} ${u.issueId} (${u.priority}, ${u.status}, moved ${u.since})`);
    const more = c.urgent.length > NAMED ? `, and ${c.urgent.length - NAMED} more` : '';
    line += ` FIRST, before anything else below: ${c.urgent.length} urgent issue${agrees(c.urgent.length, ' is', 's are')} already under way from the session before you (${named.join('; ')}${more}). Read each one's comments and latest decision (\`forge-runner api issues/<id>/comments\`, \`forge-runner api issues/<id>/events\`) and carry ${agrees(c.urgent.length, 'it', 'them')} on, or record why you do not, before you take other work.`;
  }
  if (c.held > 0) {
    line += ` ${c.held} ${c.urgent.length > 0 ? 'more ' : ''}urgent issue${agrees(c.held, ' is', 's are')} under way but held, not listed: ${agrees(c.held, 'its', "each one's")} own decision waits on what Forge reads, and you are woken when that happens.`;
  }
  if (c.messages.length > 0) {
    const said = c.messages.slice(-NAMED).map((m) => `[${m.at}] ${JSON.stringify(clip(m.body))}`);
    line += ` ${c.messages.length} message${agrees(c.messages.length, ' was', 's were')} sent to the session before you and never read by it (${said.join('; ')}): treat ${agrees(c.messages.length, 'it', 'them')} as sent to you.`;
  }
  return line;
}

/** A brief with the hand-over at its head: after the `Pass.` it opens on, or before the order a first brief opens on. */
export function withCarried(text: string, carried: string): string {
  if (carried === '' || text === '') return text;
  return text.startsWith('Pass.')
    ? `Pass.${carried}${text.slice('Pass.'.length)}`
    : `${carried.trimStart()} ${text}`;
}

/** A pass's work with the hand-over at the head of its first brief, and of its nudge where that nudge is the whole of it (ISS-1777). */
export async function withHandover(
  work: MasterWork,
  projectId: string,
  before: readonly string[] | null,
): Promise<MasterWork> {
  const handover = carriedLine(await readCarried(projectId));
  return {
    ...work,
    nudge: before === null ? withCarried(work.nudge, handover) : work.nudge,
    owedLine: withCarried(work.owedLine, handover),
  };
}

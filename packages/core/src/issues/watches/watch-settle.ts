// Settling the watches (ISS-1638, REQ-122 BC-13..15): each open watch reads the rows its source logged
// since it was armed and writes ONE outcome, citing the rows:
//   bad pattern observed      -> `tripped`, and the issue reopens itself citing them (a bad row wins
//                                over an expected one: the harm is the news);
//   expected behaviour seen   -> `passed`, said on the issue with the rows;
//   deadline came, nothing    -> `unwitnessed`, listed in the owner's daily line, blocking nothing;
//                                one whose source could not be read keeps why (`unread_reason`).
// Core runs no step on an agent's behalf here: it reads its own logs and says what they hold. A
// withdrawn watch is gone from the table (`watch-edit.ts`), so no pass reads it again.

import { and, eq, gte, lt } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { issues } from '../../db/schema.js';
import { issueWatches } from '../../db/schema-issue-watches.js';
import { logger } from '../../lib/logger.js';
import { issueDisplayIds } from '../display-ids.js';
import { reopenOnCheckFail } from '../fail-reopen.js';
import { postIssueNotice } from '../ports.js';
import { readRunLog } from './watch-runs.js';
import { isReadableSource, readWatchRows, type WatchRow } from './watch-sources.js';

const CITED_ROWS = 5;

export interface WatchSettleResult {
  passed: number;
  tripped: number;
  unwitnessed: number;
  open: number;
}

const cite = (rows: readonly WatchRow[]) =>
  rows
    .map(
      (r) =>
        `${r.run ? `run ${r.run} step ${r.step}` : r.id} (${r.at}): ${JSON.stringify(r.excerpt.slice(0, 120))}`,
    )
    .join('; ');

type OpenWatch = typeof issueWatches.$inferSelect;

/** The rows each pattern matched since the watch was armed, or why its source could not be read. */
async function readWatch(
  w: OpenWatch,
  projectId: string,
): Promise<{ bad: WatchRow[]; good: WatchRow[] } | { unread: string }> {
  if (w.source === 'workflow_runs') {
    const log = await readRunLog({
      projectId,
      scope: w.scope,
      since: w.since,
      badPattern: w.badPattern,
      expectedPattern: w.expectedPattern,
      limit: CITED_ROWS,
    });
    return log.ok ? log : { unread: log.reason };
  }
  const read = (pattern: string) =>
    readWatchRows(db, {
      source: w.source as never,
      projectId,
      scope: w.scope,
      pattern,
      since: w.since,
      limit: CITED_ROWS,
    });
  const bad = await read(w.badPattern);
  return { bad, good: bad.length === 0 ? await read(w.expectedPattern) : [] };
}

/**
 * Settle every open watch once. A source that could not be read keeps why, and says it at the
 * deadline; a read that threw is logged and the watch stays open for the next pass.
 */
export async function settleWatches(now: Date = new Date()): Promise<WatchSettleResult> {
  const out: WatchSettleResult = { passed: 0, tripped: 0, unwitnessed: 0, open: 0 };
  const open = await db
    .select({ w: issueWatches, projectId: issues.projectId })
    .from(issueWatches)
    .innerJoin(issues, eq(issues.id, issueWatches.issueId))
    .where(eq(issueWatches.status, 'open'));
  for (const { w, projectId } of open) {
    try {
      if (!isReadableSource(w.source)) {
        out.open += 1;
        continue;
      }
      const got = await readWatch(w, projectId);
      const unreadReason = 'unread' in got ? got.unread : null;
      const none: WatchRow[] = [];
      const { bad, good } = 'unread' in got ? { bad: none, good: none } : got;
      const outcome =
        bad.length > 0
          ? ('tripped' as const)
          : good.length > 0
            ? ('passed' as const)
            : w.deadline.getTime() <= now.getTime()
              ? ('unwitnessed' as const)
              : null;
      if (outcome === null) {
        out.open += 1;
        if (unreadReason !== w.unreadReason) {
          await db
            .update(issueWatches)
            .set({ unreadReason })
            .where(and(eq(issueWatches.id, w.id), eq(issueWatches.status, 'open')));
        }
        continue;
      }
      const evidence = outcome === 'tripped' ? bad : good;
      const [won] = await db
        .update(issueWatches)
        .set({
          status: outcome,
          evidence: evidence.length > 0 ? evidence : null,
          settledAt: now,
          unreadReason,
        })
        // a watch withdrawn or edited since it was read is not settled on what it no longer says
        .where(
          and(
            eq(issueWatches.id, w.id),
            eq(issueWatches.status, 'open'),
            eq(issueWatches.expectedPattern, w.expectedPattern),
            eq(issueWatches.badPattern, w.badPattern),
            eq(issueWatches.deadline, w.deadline),
          ),
        )
        .returning({ id: issueWatches.id });
      if (!won) continue;
      out[outcome] += 1;
      const key = (await issueDisplayIds([w.issueId])).get(w.issueId) ?? w.issueId;
      const label = `Watch on ${key}${w.criterion ? ` criterion ${w.criterion}` : ''} (${w.source})`;
      if (outcome === 'tripped') {
        await reopenOnCheckFail({
          issueId: w.issueId,
          what: `${label} saw its bad pattern /${w.badPattern}/ in ${cite(bad)}`,
        });
      } else if (outcome === 'passed') {
        await postIssueNotice({
          issueId: w.issueId,
          authorId: w.createdBy,
          body: `${label} observed the expected behaviour /${w.expectedPattern}/ in ${cite(good)}: recorded as a pass.`,
        });
      }
    } catch (err) {
      logger.error({ err, watchId: w.id }, 'issue watch: settle failed, left open');
    }
  }
  return out;
}

/** Watches whose deadline came with nothing observed in the window: the owner's daily line names them. */
export async function unwitnessedWatchLine(since: Date, until: Date, projectId: string) {
  const rows = await db
    .select({
      id: issueWatches.id,
      issueId: issueWatches.issueId,
      source: issueWatches.source,
      criterion: issueWatches.criterion,
      unreadReason: issueWatches.unreadReason,
    })
    .from(issueWatches)
    .innerJoin(issues, eq(issues.id, issueWatches.issueId))
    .where(
      and(
        eq(issues.projectId, projectId),
        eq(issueWatches.status, 'unwitnessed'),
        gte(issueWatches.settledAt, since),
        lt(issueWatches.settledAt, until),
      ),
    );
  if (rows.length === 0) return null;
  const keys = await issueDisplayIds(rows.map((r) => r.issueId));
  const name = (r: (typeof rows)[number]) =>
    `${keys.get(r.issueId) ?? r.issueId}${r.criterion ? ` c${r.criterion}` : ''} (${r.source})`;
  const quiet = rows.filter((r) => r.unreadReason === null);
  const unread = rows.filter((r) => r.unreadReason !== null);
  const watches = (n: number) => `${n} watch${n === 1 ? '' : 'es'}`;
  return [
    quiet.length > 0
      ? `${watches(quiet.length)} reached the deadline with nothing observed: ${quiet.map(name).join(', ')}.`
      : null,
    unread.length > 0
      ? `${watches(unread.length)} could not read ${unread.length === 1 ? 'its' : 'their'} source by the deadline: ${unread.map((r) => `${name(r)}: ${r.unreadReason}`).join('; ')}.`
      : null,
    'They block nothing.',
  ]
    .filter(Boolean)
    .join(' ');
}

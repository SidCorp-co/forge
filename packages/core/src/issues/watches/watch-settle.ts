// Settling the watches (ISS-1638, REQ-122 BC-13..15): each open watch reads the rows its source logged
// since it was armed and writes ONE outcome, citing the rows:
//   bad pattern observed      -> `tripped`, and the issue reopens itself citing them (a bad row wins
//                                over an expected one: the harm is the news);
//   expected behaviour seen   -> `passed`, said on the issue with the rows;
//   deadline came, nothing    -> `unwitnessed`, listed in the owner's daily line, blocking nothing.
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
import { isReadableSource, readWatchRows, type WatchRow } from './watch-sources.js';

const CITED_ROWS = 5;

export interface WatchSettleResult {
  passed: number;
  tripped: number;
  unwitnessed: number;
  open: number;
}

const cite = (rows: readonly WatchRow[]) =>
  rows.map((r) => `${r.id} (${r.at}): ${JSON.stringify(r.excerpt.slice(0, 120))}`).join('; ');

/** Settle every open watch once; one that cannot be read is logged and stays open for the next pass. */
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
      const good = bad.length === 0 ? await read(w.expectedPattern) : [];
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
        continue;
      }
      const evidence = outcome === 'tripped' ? bad : good;
      const [won] = await db
        .update(issueWatches)
        .set({ status: outcome, evidence: evidence.length > 0 ? evidence : null, settledAt: now })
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
  const named = rows.map(
    (r) =>
      `${keys.get(r.issueId) ?? r.issueId}${r.criterion ? ` c${r.criterion}` : ''} (${r.source})`,
  );
  return `${rows.length} watch${rows.length === 1 ? '' : 'es'} reached the deadline with nothing observed: ${named.join(', ')}. They block nothing.`;
}

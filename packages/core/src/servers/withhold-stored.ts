// What a machine reported before the typed-shape rule existed is withheld AT REST, once (ISS-1847
// BC-8, round 12): read-time withholding hides a raw value from a reader, this removes it from the
// database. The same functions that decide on store and on read decide here (`report-shapes.ts`),
// so there is one rule. A withhold never aborts: a row it changes is counted per table, and the
// marker is set when the pass has run (the function is idempotent, so a re-run changes nothing).
// It is a boot backfill rather than a migration because it reads domain code (`boot-backfills.ts`).

import { and, asc, eq, gt, or, sql } from 'drizzle-orm';
import { backfillMarkedIn, markBackfillIn } from '../db/backfill-markers.js';
import { type Db, db } from '../db/client.js';
import {
  serverAccessGrants,
  serverCommands,
  serverSessionEntries,
  serverSessionLines,
  servers,
} from '../db/schema-servers.js';
import { shownBefore, shownResult } from './command-views.js';
import { maskedByOrderRules, maskedObject } from './masking.js';
import { withheldObject, withheldText } from './report-shapes.js';

/** The `backfill_markers` key set once the stored reports have been withheld. */
export const WITHHOLD_STORED_REPORTS_KEY = 'servers-withhold-stored-reports';

export interface WithholdReport {
  /** Rows changed, by table. */
  changed: Record<
    'server_commands' | 'server_access_grants' | 'server_session_entries' | 'server_session_lines',
    number
  >;
  /** Rows read, by table. */
  read: Record<keyof WithholdReport['changed'], number>;
}

type Executor = Pick<Db, 'select' | 'update' | 'transaction'>;

const PAGE = 500;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Withhold every stored report that is no typed shape. Returns null when it already ran. */
export async function runWithholdStoredReportsOnce(
  conn: Executor = db,
): Promise<WithholdReport | null> {
  if (await conn.transaction((tx) => backfillMarkedIn(tx, WITHHOLD_STORED_REPORTS_KEY)))
    return null;
  const report: WithholdReport = {
    changed: {
      server_commands: 0,
      server_access_grants: 0,
      server_session_entries: 0,
      server_session_lines: 0,
    },
    read: {
      server_commands: 0,
      server_access_grants: 0,
      server_session_entries: 0,
      server_session_lines: 0,
    },
  };

  const kinds = new Map(
    (await conn.select({ name: servers.name, kind: servers.kind }).from(servers)).map((s) => [
      s.name,
      s.kind as string,
    ]),
  );

  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const page = await conn
      .select()
      .from(serverCommands)
      .where(gt(serverCommands.id, after))
      .orderBy(asc(serverCommands.id))
      .limit(PAGE);
    if (page.length === 0) break;
    for (const r of page) {
      report.read.server_commands += 1;
      const at = (field: string) => ({ kind: kinds.get(r.serverName), action: r.action, field });
      const next = {
        params: maskedObject(r.params, at('params')),
        before: r.before === null ? null : shownBefore(r.before, at('before')),
        after: r.after === null ? null : withheldObject(r.after, at('after')),
        result: r.result === null ? null : shownResult(r, r.result, at('result')),
        decisionNote:
          r.decisionNote === null ? null : maskedByOrderRules(r.decisionNote, at('note')),
      };
      if (
        same(next, {
          params: r.params,
          before: r.before,
          after: r.after,
          result: r.result,
          decisionNote: r.decisionNote,
        })
      )
        continue;
      await conn.update(serverCommands).set(next).where(eq(serverCommands.id, r.id));
      report.changed.server_commands += 1;
    }
    after = page[page.length - 1]?.id ?? after;
  }

  after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const page = await conn
      .select()
      .from(serverAccessGrants)
      .where(gt(serverAccessGrants.id, after))
      .orderBy(asc(serverAccessGrants.id))
      .limit(PAGE);
    if (page.length === 0) break;
    for (const r of page) {
      report.read.server_access_grants += 1;
      const at = (field: string) => ({ kind: r.kind as string, action: 'grant', field });
      const next = {
        scope: maskedObject(r.scope, at('scope')),
        certificate: r.certificate === null ? null : withheldText(r.certificate, at('certificate')),
        result: r.result === null ? null : withheldText(r.result, at('result')),
        decisionNote:
          r.decisionNote === null ? null : maskedByOrderRules(r.decisionNote, at('note')),
      };
      if (
        same(next, {
          scope: r.scope,
          certificate: r.certificate,
          result: r.result,
          decisionNote: r.decisionNote,
        })
      )
        continue;
      await conn.update(serverAccessGrants).set(next).where(eq(serverAccessGrants.id, r.id));
      report.changed.server_access_grants += 1;
    }
    after = page[page.length - 1]?.id ?? after;
  }

  let cursor: { sessionId: string; seq: number } | null = null;
  for (;;) {
    const page: (typeof serverSessionEntries.$inferSelect)[] = await conn
      .select()
      .from(serverSessionEntries)
      .where(
        cursor
          ? or(
              gt(serverSessionEntries.sessionId, cursor.sessionId),
              and(
                eq(serverSessionEntries.sessionId, cursor.sessionId),
                gt(serverSessionEntries.seq, cursor.seq),
              ),
            )
          : sql`true`,
      )
      .orderBy(asc(serverSessionEntries.sessionId), asc(serverSessionEntries.seq))
      .limit(PAGE);
    if (page.length === 0) break;
    for (const r of page) {
      report.read.server_session_entries += 1;
      const next = maskedByOrderRules(r.text, { action: 'session', field: r.kind });
      if (next === r.text) continue;
      await conn
        .update(serverSessionEntries)
        .set({ text: next })
        .where(
          and(eq(serverSessionEntries.sessionId, r.sessionId), eq(serverSessionEntries.seq, r.seq)),
        );
      report.changed.server_session_entries += 1;
    }
    const last: typeof serverSessionEntries.$inferSelect | undefined = page[page.length - 1];
    cursor = last ? { sessionId: last.sessionId, seq: last.seq } : cursor;
  }

  after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const page = await conn
      .select({ id: serverSessionLines.id, text: serverSessionLines.text })
      .from(serverSessionLines)
      .where(gt(serverSessionLines.id, after))
      .orderBy(asc(serverSessionLines.id))
      .limit(PAGE);
    if (page.length === 0) break;
    for (const r of page) {
      report.read.server_session_lines += 1;
      const next = maskedByOrderRules(r.text, { action: 'session', field: 'command' });
      if (next === r.text) continue;
      await conn
        .update(serverSessionLines)
        .set({ text: next })
        .where(eq(serverSessionLines.id, r.id));
      report.changed.server_session_lines += 1;
    }
    after = page[page.length - 1]?.id ?? after;
  }

  await conn.transaction((tx) => markBackfillIn(tx, WITHHOLD_STORED_REPORTS_KEY, report));
  return report;
}

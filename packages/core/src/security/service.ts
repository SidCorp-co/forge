// The security finding record and the shared IOC list (REQ-149, ISS-2147). A check's script reports
// what it sees; this diff-stores it. Only a fingerprint not yet on the record is `fresh`, and `fresh`
// is the whole wake: the script prints its `::forge alert` for those and for nothing else.

import {
  type FindingReportOutcome,
  type FindingView,
  findingReportSchema,
  type IocEntry,
  type SecurityCheck,
} from '@forge/contracts/security';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { securityFindings, securityIocs } from '../db/schema-security.js';
import { jsonPointer, type Refusal } from '../lib/refusal.js';
import { readProjectDocument } from '../project-config/index.js';
import { diffFindings, enablementRefusal } from './rules.js';

export type Outcome<T> = { ok: true; value: T } | { ok: false; refusals: Refusal[] };

type FindingRow = typeof securityFindings.$inferSelect;

function viewOf(row: FindingRow): FindingView {
  return {
    id: row.id,
    check: row.check as SecurityCheck,
    fingerprint: row.fingerprint,
    summary: row.summary,
    state: row.state as FindingView['state'],
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    acknowledgedBy: row.acknowledgedBy,
    acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
  };
}

async function securityOf(projectId: string) {
  return (await readProjectDocument(projectId))?.document.security;
}

/**
 * One check's report. Refused by name where the project opts into no security (or not this check) or
 * the body is not a report; otherwise stored: a fingerprint not on the record is inserted `new`, one
 * that is only moves `last_seen_at`. Two reports racing for one fingerprint wake once: the insert
 * is `ON CONFLICT DO NOTHING` and only the rows it returns are fresh.
 */
export async function reportFindings(args: {
  projectId: string;
  body: unknown;
  now?: Date;
}): Promise<Outcome<FindingReportOutcome>> {
  const parsed = findingReportSchema.safeParse(args.body);
  if (!parsed.success) {
    return {
      ok: false,
      refusals: parsed.error.issues.map((i) => ({
        code: 'SECURITY_REPORT_INVALID',
        path: jsonPointer(i.path),
        detail: `${i.message}. A report is { check, findings: [{ fingerprint, summary }] }; nothing was recorded.`,
      })),
    };
  }
  const report = parsed.data;
  const refusal = enablementRefusal(await securityOf(args.projectId), report.check);
  if (refusal) return { ok: false, refusals: [refusal] };

  const now = args.now ?? new Date();
  const value = await db.transaction(async (tx) => {
    const fingerprints = report.findings.map((f) => f.fingerprint);
    const stored =
      fingerprints.length === 0
        ? []
        : await tx
            .select({ fingerprint: securityFindings.fingerprint, state: securityFindings.state })
            .from(securityFindings)
            .where(
              and(
                eq(securityFindings.projectId, args.projectId),
                eq(securityFindings.check, report.check),
                inArray(securityFindings.fingerprint, fingerprints),
              ),
            );
    const diff = diffFindings(
      report.findings,
      stored.map((s) => ({ fingerprint: s.fingerprint, state: s.state as 'new' | 'acknowledged' })),
    );
    const inserted =
      diff.fresh.length === 0
        ? []
        : await tx
            .insert(securityFindings)
            .values(
              diff.fresh.map((f) => ({
                projectId: args.projectId,
                check: report.check,
                fingerprint: f.fingerprint,
                summary: f.summary,
                state: 'new',
                firstSeenAt: now,
                lastSeenAt: now,
              })),
            )
            .onConflictDoNothing()
            .returning();
    const held = [...diff.seen, ...diff.acknowledged];
    if (held.length > 0) {
      await tx
        .update(securityFindings)
        .set({ lastSeenAt: now })
        .where(
          and(
            eq(securityFindings.projectId, args.projectId),
            eq(securityFindings.check, report.check),
            inArray(securityFindings.fingerprint, held),
          ),
        );
    }
    return {
      fresh: inserted.map(viewOf),
      seen: diff.seen.length + (diff.fresh.length - inserted.length),
      acknowledged: diff.acknowledged.length,
      wake: inserted.length > 0,
    } satisfies FindingReportOutcome;
  });
  return { ok: true, value };
}

export async function listFindings(args: {
  projectId: string;
  state?: FindingView['state'];
  check?: SecurityCheck;
}): Promise<Outcome<FindingView[]>> {
  const refusal = enablementRefusal(await securityOf(args.projectId), null);
  if (refusal) return { ok: false, refusals: [refusal] };
  const rows = await db
    .select()
    .from(securityFindings)
    .where(
      and(
        eq(securityFindings.projectId, args.projectId),
        args.state ? eq(securityFindings.state, args.state) : undefined,
        args.check ? eq(securityFindings.check, args.check) : undefined,
      ),
    )
    .orderBy(desc(securityFindings.lastSeenAt))
    .limit(500);
  return { ok: true, value: rows.map(viewOf) };
}

/** Acknowledge one finding of the project: from then on a report of it wakes nothing. */
export async function acknowledgeFinding(args: {
  projectId: string;
  findingId: string;
  userId: string;
  now?: Date;
}): Promise<Outcome<FindingView>> {
  const [row] = await db
    .select()
    .from(securityFindings)
    .where(
      and(eq(securityFindings.id, args.findingId), eq(securityFindings.projectId, args.projectId)),
    )
    .limit(1);
  if (!row) {
    return {
      ok: false,
      refusals: [
        {
          code: 'SECURITY_FINDING_NOT_FOUND',
          path: '/findingId',
          detail: `no finding ${args.findingId} on this project's record`,
        },
      ],
    };
  }
  const [updated] = await db
    .update(securityFindings)
    .set({
      state: 'acknowledged',
      acknowledgedBy: args.userId,
      acknowledgedAt: args.now ?? new Date(),
    })
    .where(and(eq(securityFindings.id, row.id), eq(securityFindings.state, 'new')))
    .returning();
  if (!updated) {
    return {
      ok: false,
      refusals: [
        {
          code: 'SECURITY_FINDING_ALREADY_ACKNOWLEDGED',
          path: '/findingId',
          detail: `finding ${row.id} was acknowledged at ${row.acknowledgedAt?.toISOString() ?? 'an earlier time'}; nothing changed`,
        },
      ],
    };
  }
  return { ok: true, value: viewOf(updated) };
}

/**
 * The Forge-level IOC list, as a check reads it. Read through a project that opted into security:
 * a project without the block reads nothing. `scope` narrows to the indicators of one place (`log`
 * for the edge-log check, `ssh` for logins).
 */
export async function listIocs(args: {
  projectId: string;
  scope?: 'ssh' | 'log';
  kind?: IocEntry['kind'];
}): Promise<Outcome<IocEntry[]>> {
  const refusal = enablementRefusal(await securityOf(args.projectId), null);
  if (refusal) return { ok: false, refusals: [refusal] };
  const rows = await db
    .select()
    .from(securityIocs)
    .where(
      and(
        args.scope ? sql`${args.scope} = ANY(${securityIocs.scopes})` : undefined,
        args.kind ? eq(securityIocs.kind, args.kind) : undefined,
      ),
    )
    .orderBy(asc(securityIocs.kind), asc(securityIocs.value));
  return {
    ok: true,
    value: rows.map((r) => ({
      kind: r.kind as IocEntry['kind'],
      value: r.value,
      scopes: r.scopes as IocEntry['scopes'],
    })),
  };
}

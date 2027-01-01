// How a job stands in an asked-retry chain (ISS-2420): read from the retry events its history and
// the stopped job's carry (`retry-asked.ts:recordRetry`), so the job, the issue it served and the
// steward run it ran as each say what it retries, or what retried it, why and who asked.

import type { JobRetryEnd, JobRetryLinks } from '@forge/contracts/jobs';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { jobEvents } from '../db/schema.js';

interface RetryEvent {
  jobId: string;
  data: { actor?: unknown; reason?: unknown; retries?: unknown; retriedBy?: unknown };
  ts: Date;
}

const endOf = (e: RetryEvent, other: unknown): JobRetryEnd | null =>
  typeof other === 'string'
    ? {
        jobId: other,
        reason: String(e.data.reason ?? ''),
        askedBy: String(e.data.actor ?? ''),
        at: e.ts.toISOString(),
      }
    : null;

/** Each job's asked-retry links, read from the retry events on its history; a job with none is absent. */
export async function retryLinksOf(jobIds: readonly string[]): Promise<Map<string, JobRetryLinks>> {
  const out = new Map<string, JobRetryLinks>();
  if (jobIds.length === 0) return out;
  const rows = (await db
    .select({ jobId: jobEvents.jobId, data: jobEvents.data, ts: jobEvents.ts })
    .from(jobEvents)
    .where(
      and(
        inArray(jobEvents.jobId, [...jobIds]),
        eq(jobEvents.kind, 'intervention'),
        sql`${jobEvents.data} ->> 'action' = 'retry'`,
      ),
    )
    .orderBy(jobEvents.jobId, jobEvents.seq)) as RetryEvent[];
  for (const e of rows) {
    const links = out.get(e.jobId) ?? { retries: null, retriedBy: null };
    links.retries = endOf(e, e.data.retries) ?? links.retries;
    links.retriedBy = endOf(e, e.data.retriedBy) ?? links.retriedBy;
    out.set(e.jobId, links);
  }
  return out;
}

/** Whether the job is an asked retry of a stopped job, which never continues the stopped session. */
export async function isAskedRetry(jobId: string): Promise<boolean> {
  return (await retryLinksOf([jobId])).get(jobId)?.retries != null;
}

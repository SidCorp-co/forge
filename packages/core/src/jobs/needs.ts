import { eq } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { issueLabels, labels } from '../db/schema.js';
import { requiredCapabilitiesFault, requiredCapabilitiesOfLabels } from '../runners/index.js';
import { refuseJob } from './refusals.js';

/**
 * A job's payload with what its issue's labels say it needs (ISS-1486): the one `needs:<platform>`
 * label becomes `requiredCapabilities.os`, so the job runs only on a box of that platform. A job
 * that already declares its own requirement keeps it, after the shape is checked; an issue whose
 * labels name no valid platform, or two, is refused by name rather than routed to either.
 */
export async function payloadWithNeeds(
  tx: Tx,
  job: { issueId?: string | null | undefined; payload?: unknown },
): Promise<Record<string, unknown>> {
  const payload = (job.payload ?? {}) as Record<string, unknown>;
  const declared = payload.requiredCapabilities;
  const fault = requiredCapabilitiesFault(declared);
  if (fault) throw refuseJob('JOB_REFUSED', fault, '/payload/requiredCapabilities');
  if (declared !== undefined || !job.issueId) return payload;

  const rows = await tx
    .select({ name: labels.name })
    .from(issueLabels)
    .innerJoin(labels, eq(labels.id, issueLabels.labelId))
    .where(eq(issueLabels.issueId, job.issueId));
  const needs = requiredCapabilitiesOfLabels(rows.map((r) => r.name));
  if ('fault' in needs) throw refuseJob('JOB_REFUSED', needs.fault, '/issueId');
  return needs.required ? { ...payload, requiredCapabilities: needs.required } : payload;
}

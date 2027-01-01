import { eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pipelineRuns } from '../db/schema.js';
import { repoPullRequests } from '../db/schema-repo-projection.js';
import { sourceHostForBinding } from '../integrations/source-host/index.js';
import { label, mergeStepsOf } from './change-request-roster.js';

/** What the accept of a change-request release says of a grant its merges lack; null where nothing. */
export async function mergeGrantNotice(runId: string): Promise<string | null> {
  const [run] = await db
    .select({ metadata: pipelineRuns.metadata })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);
  const steps = mergeStepsOf(run?.metadata) ?? [];
  if (steps.length === 0) return null;
  const merges = steps.map(label).join(', ');
  try {
    const requests = await db
      .select({ bindingId: repoPullRequests.bindingId, projectId: repoPullRequests.projectId })
      .from(repoPullRequests)
      .where(
        inArray(
          repoPullRequests.id,
          steps.map((s) => s.pullRequestId),
        ),
      );
    const bindings = new Map(requests.map((r) => [r.bindingId, r.projectId]));
    const gaps = await Promise.all(
      [...bindings].map(async ([id, projectId]) =>
        (await sourceHostForBinding(id, projectId)).mergeGrantGap?.(),
      ),
    );
    const said = gaps.filter(Boolean).join(' ');
    return said ? `${said} This blocks the merge of ${merges}.` : null;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return `Whether the merge of ${merges} is granted could not be checked: ${why}`;
  }
}

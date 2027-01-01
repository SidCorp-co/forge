import type { SupportForgeActRequest } from '@forge/contracts/support-channel';
import { applyMergeMarker, listIssues, settleReleaseOnMark } from '../issues/index.js';
import { actorFor, permissionRefusalFor, projectResource } from '../permissions/index.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';

/** His permission on the project, as the act's own route asks it, or the refusal it would meet. */
export async function permitted(
  userId: string,
  projectId: string,
  permission: 'project.write' | 'project.admin',
  what: string,
): Promise<OpsOutcome<never> | null> {
  const refused = await permissionRefusalFor(
    actorFor(userId),
    permission,
    projectResource(projectId),
    what,
  );
  return refused
    ? { ok: false, refusals: [{ code: refused.code, path: '/act', detail: refused.detail }] }
    : null;
}

/** The merge mark, as `POST /api/issues/:id/merge` makes it: a person's claim that the work landed. */
export async function markMerged(
  input: SupportForgeActRequest,
  reason: string | undefined,
  at: { projectId: string; userId: string },
): Promise<OpsOutcome<{ key: string; recorded: string }>> {
  const denied = await permitted(
    at.userId,
    at.projectId,
    'project.write',
    'marking an issue merged',
  );
  if (denied) return denied;
  const listed = await listIssues(
    at.projectId,
    { key: input.item },
    { sort: 'updatedAt:desc', limit: 1, offset: 0 },
  );
  // a key that is no issue reference is refused by the list's own words, not as one not held
  if (!listed.ok) {
    return no(
      'OPS_ISSUE_UNKNOWN',
      '/item',
      `${listed.message.replace(/\.?$/, '.')} Nothing was done`,
    );
  }
  const issue = listed.rows[0];
  if (!issue) {
    return no(
      'OPS_ISSUE_UNKNOWN',
      '/item',
      `this project holds no issue ${input.item}. Nothing was done`,
    );
  }
  const hookActor = { type: 'user' as const, id: at.userId, agency: 'human' as const };
  const marked = await applyMergeMarker({
    issue: { id: issue.id, projectId: at.projectId, mergedAt: issue.mergedAt ?? null },
    op: 'mark',
    ...(reason ? { note: reason } : {}),
    ...(input.commit ? { commit: input.commit } : {}),
    actor: { agency: 'human', commentAuthorId: at.userId, hookActor, box: null },
  });
  await settleReleaseOnMark(issue.id, hookActor);
  return { ok: true, value: { key: input.item, recorded: `${marked.mark}: ${marked.markDetail}` } };
}

// REQ-137 BC-2: only a release moves an issue to `awaiting_release`, and never before its release
// note is saved.

import { ReleaseNotesSectionSchema } from '@forge/contracts/release-notes';
import { eq } from 'drizzle-orm';
import { issues } from '../db/schema.js';
import type { GuardContext, GuardFault } from './transition-guards.js';

export async function byReleaseFault(
  ctx: GuardContext,
  releaseRunId: string | undefined,
): Promise<GuardFault | null> {
  const [row] = await ctx.executor
    .select({ claimedBy: issues.releaseBatchRunId })
    .from(issues)
    .where(eq(issues.id, ctx.issue.id))
    .limit(1);
  if (releaseRunId && row?.claimedBy === releaseRunId) return null;
  const { id, projectId } = ctx.issue;
  return {
    code: 'AWAITING_RELEASE_BY_RELEASE_ONLY',
    detail: `only a release moves an issue to \`awaiting_release\`, so \`${ctx.from}\` → \`awaiting_release\` by hand is refused. Record the landing (\`POST /api/issues/${id}/merge\`, naming the \`commit\` or the \`landing\`), which moves no status; the release that carries the issue moves it: cut one naming it (\`POST /api/projects/${projectId}/release-batches\`), or record one already made (\`POST /api/projects/${projectId}/release-records\`). To set the work down instead, move it to \`needs_info\` or \`on_hold\`.`,
    details: { from: ctx.from, to: ctx.to, movedBy: 'release' },
  };
}

export async function releaseNoteFault(ctx: GuardContext): Promise<GuardFault | null> {
  const [row] = await ctx.executor
    .select({ note: issues.releaseNotes })
    .from(issues)
    .where(eq(issues.id, ctx.issue.id))
    .limit(1);
  const section = (row?.note as { section?: unknown } | null | undefined)?.section;
  if (ReleaseNotesSectionSchema.safeParse(section).success) return null;
  return {
    code: 'AWAITING_RELEASE_NOTE_MISSING',
    detail: `\`awaiting_release\` is entered only once the issue's release note is saved, and ${ctx.issue.id} holds no note with an accepted section. Write it (\`PATCH /api/issues/${ctx.issue.id}\` with \`releaseNotes\`), then send the release again.`,
    details: { from: ctx.from, to: ctx.to, requires: 'releaseNotes' },
  };
}

// A shipped release's note on one issue replaced (ISS-2093 c7). The page projects the note from the
// issue, so the correction is written there, with the move's event and a notice saying who and why.

import type { ReleaseNotes } from '@forge/contracts/release-notes';
import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { issues } from '../db/schema.js';
import { emitEvent } from '../outbox/index.js';
import { postIssueNotice } from './ports.js';

export async function replaceReleaseNote(
  tx: Tx,
  args: {
    issueId: string;
    projectId: string;
    version: string;
    userId: string;
    agency: 'human' | 'agent';
    reason: string;
    notes: ReleaseNotes;
  },
): Promise<ReleaseNotes | null> {
  const [prior] = await tx
    .select({ notes: issues.releaseNotes })
    .from(issues)
    .where(eq(issues.id, args.issueId))
    .for('update');
  const was = (prior?.notes ?? null) as ReleaseNotes | null;
  await tx
    .update(issues)
    .set({ releaseNotes: args.notes, updatedAt: sql`now()` })
    .where(eq(issues.id, args.issueId));
  await emitEvent(tx, 'issue.updated', {
    issueId: args.issueId,
    projectId: args.projectId,
    actor: { type: 'user', id: args.userId, agency: args.agency },
    fields: ['releaseNotes'],
    before: { releaseNotes: was },
    after: { releaseNotes: args.notes },
  });
  await postIssueNotice(
    {
      issueId: args.issueId,
      authorId: args.userId,
      body: `The note release ${args.version} shows for this issue was corrected: ${args.reason}`,
    },
    tx,
  );
  return was;
}

import { applyStatusTransition } from '../../src/issues/index.js';
import { createTestIssue } from './factories.js';

/** An open issue parked at needs_info the way an agent parks it, which mints the question a person owes. */
export async function issueWithOpenQuestion(projectId: string, ownerId: string, seq: number) {
  const issue = await createTestIssue(projectId, ownerId, seq, {
    status: 'open',
    createdAt: new Date(Date.now() - 3_600_000),
  });
  await applyStatusTransition(
    { id: issue.id, projectId, status: 'open', reopenCount: 0 },
    'needs_info',
    { id: ownerId, ownerId },
    {
      reason: 'needs a decision',
      transitionReason: 'needs a decision',
      needs: 'Whether to keep this',
      waitingKind: 'needs_decision',
      serious: true,
    },
  );
  return issue;
}

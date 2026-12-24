// An approval names a commit that production can reach through the binding's own branch (ISS-2208).
// A caller's commit is a claim: the approval stores it as fact only where it is the head of the
// branch each production deploy binding builds, or ahead of that head (work judged on a branch the
// release's promotion merge has not yet carried; `approved-head-descendant.ts` accepts the merge
// at deploy). Any other commit is refused by name, never stored.

import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pipelineRuns } from '../db/schema.js';
import { resolveSourceHost } from '../integrations/source-host/index.js';
import {
  bindingOf,
  deployedPlacesOf,
  environmentsOf,
  readProjectDocument,
} from '../project-config/index.js';
import { mergeStepsOf } from './change-request-roster.js';
import { deployCommitOf } from './deploy-once.js';
import { refuseRelease } from './refuse.js';

export async function assertApprovalNamesBindingHead(args: {
  projectId: string;
  runId: string;
  commit: string;
}): Promise<void> {
  const [run] = await db
    .select({ metadata: pipelineRuns.metadata })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, args.runId))
    .limit(1);
  // a release that merges change requests approves the requests' heads, which no branch holds yet
  if (mergeStepsOf(run?.metadata)) return;
  const held = await readProjectDocument(args.projectId);
  if (!held) return;
  const claimed = args.commit.toLowerCase();
  const bindings = environmentsOf(held.document)
    .filter((e) => e.declaration.tier === 'production')
    .flatMap(deployedPlacesOf)
    .map(bindingOf)
    .filter((b): b is string => b !== null);
  for (const bindingId of new Set(bindings)) {
    const { commit: head, why } = await deployCommitOf(args.projectId, bindingId);
    if (!head) {
      throw refuseRelease(
        'RELEASE_DEPLOY_HEAD_UNKNOWN',
        `the approval names ${claimed.slice(0, 7)}, but the head of the branch deploy binding ${bindingId} builds from cannot be read (${why ?? 'no reason given'}), so it cannot be checked against what the deploy would build. Nothing was recorded. Declare the binding's environment deploysFrom and make the source host readable, then ask again.`,
        '/evidence/commit',
      );
    }
    if (head === claimed) continue;
    const read = await (await resolveSourceHost(args.projectId, 'kernel')).compareFiles(
      head,
      claimed,
    );
    if ('status' in read && read.status === 'ahead') continue;
    const how =
      'why' in read ? `the comparison failed: ${read.why}` : `it is ${read.status} of that head`;
    throw refuseRelease(
      'RELEASE_APPROVAL_COMMIT_NOT_HEAD',
      `the approval names ${claimed.slice(0, 7)}, which is not the head (${head.slice(0, 7)}) of the branch deploy binding ${bindingId} builds from, nor ahead of it (${how}), so the deploy would never build it. Nothing was recorded. Ask the approval at ${head.slice(0, 7)}, or at a commit that descends from it (POST /api/projects/${args.projectId}/release-batches/${args.runId}/approvals).`,
      '/evidence/commit',
    );
  }
}

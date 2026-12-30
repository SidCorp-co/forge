import { OWNER_ASK_LIST } from '../../guides/index.js';
import { taughtBody } from '../../knowledge/index.js';

/** The taught text of the `release_batch` step's system-prompt block (ISS-764, REQ-140 BC-1). */
export const RELEASE_BATCH_STATE_SLUG = 'release-batch-state';

/** The block, read at the project's tiers: an ISSUE-LESS job on a `kind='system'` run, ids as placeholders. */
export function releaseBatchStatePrompt(projectId?: string): Promise<string> {
  return taughtBody(RELEASE_BATCH_STATE_SLUG, { ownerAsks: OWNER_ASK_LIST }, projectId);
}

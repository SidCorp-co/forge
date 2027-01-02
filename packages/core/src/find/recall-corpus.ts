// The recall corpus core ships (ISS-2290 c6 c7): the check runs on every boot with no person configuring it.
// Measured 2027-01-02 on forge-dev (BAAI/bge-m3) through both served searches at their default topK: every
// paraphrase found its precedent in the top five and both nonsense queries matched nothing in either store.
// A precedent rewritten or retired makes its misses name it: re-measure then, never widen the check.
// EMBEDDINGS_RECALL_CORPUS still overrides it, with a corpus of its own project by id or slug.

import type { RecallCorpus } from './recall-check.js';

export const SHIPPED_RECALL_CORPUS: RecallCorpus = {
  projectSlug: 'forge',
  knowledge: {
    key: 'workspace-hygiene',
    text: "Keep the workspace clean\nOwner, 2026-11-02: a run leaves its workspace as tidy as it found it: worktrees, scratch and temp folders, caches and leftover processes. Remove what you made when the work lands. Each master clears its project's stale leftovers on every pass; reviewing code, knowledge and memory is the Audit's, in its own window. A leftover points at the step that left it: fix that step, or record it as debt for the Audit. How, and what is safe to remove: `workspace-hygiene-full`.",
    paraphrases: [
      'After finishing a job, delete directories, junk files plus background programs one created.',
      'Once agents finish, wipe their disposable checkouts, junk files plus background programs.',
      "Who deletes abandoned git branches' directories, cached builds plus zombie servers after a job finishes?",
      'Housekeeping after a task: erase temporary directories, cached builds plus orphan daemons.',
      'Housekeeping duty: purge disk litter plus hung background jobs once a task ships.',
    ],
  },
  memory: {
    key: '83de78c8-228b-4489-af37-6dae4423075e',
    text: 'When folding parallel builder branches into a landing batch, reconcile migration numbers against the latest target branch and the other migrations in the batch. Renumber pending migrations as needed so they land in strictly increasing order, then verify migration ordering on the final combined tree.',
    paraphrases: [
      'Several concurrent coders merging work together must re-sequence schema change files so each one sorts after everything already upstream.',
      'Two agents wrote database upgrades with clashing sequence ids; give them fresh, ascending ids before shipping joint work.',
      'Schema change scripts from separate worktrees collide on their index; bump each to sort upward past what dev already holds.',
      'How do I fix duplicate DDL file numbering if merging several feature PRs at once?',
      'Combining work from many coders means re-indexing DB upgrade scripts so none sorts below one already merged.',
    ],
  },
  nonsense: ['zebra saxophone volcano', 'asdf qwer zxcv'],
};

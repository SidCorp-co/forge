// ISS-2403: a landing that skipped the merge check is refused at the push. `merge-check.mjs` records
// the head it passed under the repository's common git dir, which every worktree shares, and the
// pre-push hook asks for that record before the landing branch takes a commit.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ZERO = /^0{40}$/;
/** What a release cut writes (`cut-release.sh`): it folds records and changes nothing that runs. */
const RECORD_ONLY = /^(CHANGELOG\.md$|changelog\.d\/)/;

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function recordDir(root) {
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return common === null ? null : join(common, 'forge-merge-check');
}

export function recordLanding(root, head, report) {
  const dir = recordDir(root);
  if (dir === null) return false;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, head), `${report}\n`);
  return true;
}

/** Each refused push of `branch` in git's pre-push ref list, as one sentence. */
export function unchecked(root, branch, refList) {
  const out = [];
  for (const line of refList.split('\n')) {
    const [, local, remoteRef, remote] = line.trim().split(/\s+/);
    if (remoteRef !== `refs/heads/${branch}` || ZERO.test(local)) continue;
    const dir = recordDir(root);
    if (dir !== null && existsSync(join(dir, local))) continue;
    const range = ZERO.test(remote ?? '') ? null : `${remote}..${local}`;
    const changed = range === null ? null : git(root, ['diff', '--name-only', range]);
    if (changed?.split('\n').every((p) => RECORD_ONLY.test(p))) continue;
    out.push(
      `MERGE_CHECK_SKIPPED: ${local.slice(0, 12)} would land on ${branch} and no merge check passed at that commit. ` +
        `Run \`GITHUB_BASE_REF=${branch} pnpm merge-check --probes <issue id>=<criteria.json>\` on it, rebased onto ${branch}, then push that same commit.`,
    );
  }
  return out;
}

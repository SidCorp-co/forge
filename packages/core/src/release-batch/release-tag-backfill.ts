// REQ-169 (ISS-2428, FB-1850): a release Forge cut and recorded shipped before the project's source
// host was bound kept no version tag (galewshot 0.16.1), and once bound the release tag door refused
// it as not deployed outside Forge, so only a new cut could ever carry a tag. This puts `v<version>`
// on the commit the release was recorded shipping, through the binding, and records who did it on the
// release, whose page then shows the tag (`release-tag-record.ts:releaseTagOf`).

import type { ReleasePerson, ReleaseTag } from '@forge/contracts/releases';
import { releaseTagName } from '@forge/contracts/releases';
import { resolveSourceHost, SourceHostUnavailable } from '../integrations/source-host/index.js';
import { peopleOf } from '../lib/people.js';
import { writeRunMetadata } from '../pipeline/index.js';
import { refuseRelease } from './refuse.js';
import { shippedCommitDoor } from './shipped-commit.js';
import { shippedReleaseRuns } from './shipped-releases.js';
import type { LineageRun } from './version-rule.js';

const short = (sha: string) => sha.slice(0, 12);

export interface ReleaseTagBackfilled {
  name: string;
  version: string;
  commit: string;
  /** `created` where Forge put the tag now; `present` where it already stood on this commit. */
  state: 'created' | 'present';
  host: string;
  runId: string;
  /** Who put it and when, as the release now records it; null where it already stood. */
  backfill: { by: ReleasePerson | null; at: string } | null;
}

function hostFailed(doing: string, host: { fullName: string; host: string }, err: unknown) {
  const why = err instanceof Error ? err.message : String(err);
  return refuseRelease(
    'RELEASE_TAG_HOST_FAILED',
    `${host.fullName} on ${host.host} failed ${doing}: ${why}. Nothing was changed and the call is safe to repeat; if it fails the same way again, check that the project's source host binding can read commits and write tags on ${host.fullName}.`,
  );
}

async function personOf(userId: string): Promise<ReleasePerson | null> {
  const p = (await peopleOf([userId])).get(userId);
  return p ? { id: userId, ...p } : null;
}

/**
 * Backfill the tag of `run`, a release of this project wearing `version`, at `commit`: refused by name
 * where Forge did not record it shipped, where `commit` is not the commit it shipped, where the
 * repository lacks that commit, or where the tag stands on another commit; answered `present`, with
 * nothing written, where it already stands on this one.
 */
export async function backfillReleaseTag(args: {
  projectId: string;
  run: LineageRun;
  version: string;
  commit: string;
  userId: string;
}): Promise<ReleaseTagBackfilled> {
  const { projectId, run, version, commit } = args;
  const name = releaseTagName(version);
  const shipped = (await shippedReleaseRuns(projectId)).find((r) => r.runId === run.id);
  if (!shipped) {
    const why = run.releasedAt
      ? `is recorded shipped with no commit: attach the commit production serves with ${shippedCommitDoor(projectId, run.id)}, then send this again`
      : `is not recorded shipped (its run reads ${run.status}), and only a release Forge recorded as shipped gets its missing tag here`;
    throw refuseRelease(
      'RELEASE_TAG_NOT_SHIPPED',
      `release ${version} ${why}. No tag was made.`,
      '/version',
    );
  }
  if (shipped.commit !== commit) {
    throw refuseRelease(
      'RELEASE_TAG_COMMIT_NOT_RECORDED',
      `release ${version} was recorded shipping ${shipped.commit}, not ${commit}, so ${name} goes on ${short(shipped.commit)} or nowhere; nothing was tagged. Send commit ${shipped.commit}.`,
      '/commit',
    );
  }
  let host: Awaited<ReturnType<typeof resolveSourceHost>>;
  try {
    host = await resolveSourceHost(projectId, 'kernel');
  } catch (err) {
    if (err instanceof SourceHostUnavailable) {
      throw refuseRelease('RELEASE_TAG_NO_SOURCE_HOST', err.message);
    }
    throw err;
  }
  let held: Awaited<ReturnType<typeof host.readCommit>>;
  try {
    held = await host.readCommit(commit);
  } catch (err) {
    throw hostFailed(`reading commit ${short(commit)}`, host, err);
  }
  if (!held) {
    throw refuseRelease(
      'RELEASE_TAG_COMMIT_UNKNOWN',
      `${host.fullName} on ${host.host} holds no commit ${commit}, the commit release ${version} was recorded shipping, so ${name} was not made and nothing was written.`,
      '/commit',
    );
  }
  let answer: Awaited<ReturnType<typeof host.tagCommit>>;
  try {
    answer = await host.tagCommit({ name, sha: commit });
  } catch (err) {
    throw hostFailed(`tagging ${name} on ${commit}`, host, err);
  }
  if (answer.kind === 'conflict') {
    throw refuseRelease(
      'RELEASE_TAG_CONFLICT',
      `${name} already stands on ${answer.sha}, not on ${commit}, the commit release ${version} shipped; Forge never moves a tag, and nothing was written. Delete or rename the wrong tag on the host, then send this again.`,
      '/commit',
    );
  }
  const made = { name, version, commit, host: host.host, runId: run.id };
  if (answer.kind === 'present') return { ...made, state: 'present', backfill: null };
  const at = new Date().toISOString();
  const backfill = { by: await personOf(args.userId), at };
  const tag: ReleaseTag = {
    state: 'tagged',
    name,
    commit,
    created: true,
    on: null,
    code: null,
    reason: null,
    at,
    backfill,
  };
  await writeRunMetadata(run.id, { merge: { tag }, touch: false });
  return { ...made, state: 'created', backfill };
}

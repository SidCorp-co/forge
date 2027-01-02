// The release tag a project deployed outside Forge needs before its server door deploys (ISS-1986).
//
// Such a project cuts nothing: its release is the agent's record of a deploy that already happened
// (`deployed-outside.ts`), so no run exists to owe the tag (`release-tag.ts:oweReleaseTag`) until
// that record is written, which is after the deploy. The deploy script reads `v<version>` from the
// host when it starts, so without this door the tag was pushed by hand (epod v1.144.0, 2026-12-20).
// This puts `v<version>` on a landed commit through the project's source host binding, the one every
// other release tag goes through, or verifies the one already there. It writes no run and no row:
// the record that follows names the version, and finds the tag standing.

import { releaseTagName } from '@forge/contracts/releases';
import { db } from '../db/client.js';
import { resolveSourceHost, SourceHostUnavailable } from '../integrations/source-host/index.js';
import { readLandingBranches } from '../project-config/index.js';
import { resolveReleaseDeclaration } from './gate.js';
import { refuseRelease } from './refuse.js';
import { backfillReleaseTag, type ReleaseTagBackfilled } from './release-tag-backfill.js';
import { wholeCommit } from './release-tag-record.js';
import { compareReleaseVersions, formatReleaseVersion, parseReleaseVersion } from './version.js';
import { highestClaimed } from './version-rule.js';
import { givenVersionOrRefuse, readLineageRuns } from './version-store.js';

export interface ReleaseTagMade {
  name: string;
  version: string;
  commit: string;
  /** `created` where Forge put the tag now; `present` where it already stood on this commit. */
  state: 'created' | 'present';
  branch: string;
  host: string;
}

/** The door a project whose production Forge deploys, or whose landing is its delivery, uses instead. */
function otherDoor(projectId: string, kind: string): string {
  if (kind === 'no-release') {
    return `this project declares no production environment, so no release tag is made for a deploy: record the landing with POST /api/projects/${projectId}/release-records`;
  }
  return `Forge tags the release itself where it cuts it: cut it with POST /api/projects/${projectId}/release-batches, and the tag is put on the commit the release names; a release Forge already recorded shipped gets its missing tag here by its own version`;
}

function hostFailed(
  doing: string,
  host: { fullName: string; host: string },
  err: unknown,
): ReturnType<typeof refuseRelease> {
  const why = err instanceof Error ? err.message : String(err);
  return refuseRelease(
    'RELEASE_TAG_HOST_FAILED',
    `${host.fullName} on ${host.host} failed ${doing}: ${why}. Nothing was changed and the call is safe to repeat (a tag already made is read, never moved); if it fails the same way again, check that the project's source host binding can read and write tags on ${host.fullName}, then repeat.`,
  );
}

export async function makeReleaseTag(args: {
  projectId: string;
  version: string;
  commit: string;
  /** Who asks: recorded on a release whose tag is backfilled. */
  userId: string;
}): Promise<ReleaseTagMade | ReleaseTagBackfilled> {
  const { projectId } = args;
  const version = givenVersionOrRefuse(args.version);
  const name = releaseTagName(version);
  const commit = wholeCommit(args.commit);
  if (!commit) {
    throw refuseRelease(
      'RELEASE_TAG_COMMIT_SHAPE',
      `\`${args.commit}\` is not a whole commit: send the 40-character sha of the commit the deploy builds, as the source host names it.`,
      '/commit',
    );
  }

  const declaration = await resolveReleaseDeclaration(projectId);
  if (declaration?.kind !== 'external') {
    // a release Forge cut wears this version: its missing tag is backfilled (REQ-169), never made anew
    const runs = (await readLineageRuns(db, projectId)).filter((r) => r.version === version);
    const run = runs.find((r) => r.releasedAt !== null) ?? runs[0];
    if (run) return backfillReleaseTag({ projectId, run, version, commit, userId: args.userId });
    throw refuseRelease(
      'RELEASE_TAG_NOT_DEPLOYED_OUTSIDE',
      `this project's production is not deployed outside Forge${declaration ? ` (it declares \`${declaration.kind}\`)` : ''}, so there is no tag to make by hand: ${otherDoor(projectId, declaration?.kind ?? 'unknown')}.`,
    );
  }

  const runs = await readLineageRuns(db, projectId);
  const worn = runs.find(
    (r) =>
      r.version === version &&
      (r.releasedAt !== null || !['cancelled', 'failed'].includes(r.status)),
  );
  if (worn) {
    throw refuseRelease(
      'RELEASE_TAG_VERSION_WORN',
      `release ${version} is already on record for this project (run ${worn.id}), so it is a release that happened and its tag is not made again here. Read it with GET /api/projects/${projectId}/releases/${version}; a tag it lacks is read there with its reason.`,
      '/version',
    );
  }
  const highest = highestClaimed(runs);
  const given = parseReleaseVersion(version);
  if (highest && given && compareReleaseVersions(given, highest) <= 0) {
    throw refuseRelease(
      'RELEASE_TAG_VERSION_BEHIND',
      `${version} is not above ${formatReleaseVersion(highest)}, the highest version this project has claimed, so it is not the release now being deployed and a version never goes backwards. Send the version this deploy ships, above ${formatReleaseVersion(highest)}.`,
      '/version',
    );
  }

  const branches = await readLandingBranches(projectId);
  const branch = branches.promoted ?? branches.defaultBranch;
  if (!branch) {
    throw refuseRelease(
      'RELEASE_LANDING_NO_BRANCH',
      'the project document names no branch the deploy builds from (`source.git.defaultBranch`), so no commit can be shown landed: declare it with PUT /api/projects/:id/config, then repeat.',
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
  let landed: boolean;
  try {
    landed = await host.branchContains(branch, commit);
  } catch (err) {
    throw hostFailed(`reading whether ${commit.slice(0, 7)} is on \`${branch}\``, host, err);
  }
  if (!landed) {
    throw refuseRelease(
      'RELEASE_TAG_COMMIT_NOT_LANDED',
      `commit ${commit.slice(0, 7)} is not on \`${branch}\` at ${host.fullName}, so it has not landed and no tag was made. Merge its change (POST /api/issues/:id/merge-pull-request) and send the commit the merge made.`,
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
      `${name} already stands on ${answer.sha}, not on ${commit}; Forge never moves a tag. Send ${answer.sha} if that is the commit the deploy builds, or delete or rename the tag on the host if it is wrong.`,
      '/commit',
    );
  }
  return { name, version, commit, state: answer.kind, branch, host: host.host };
}

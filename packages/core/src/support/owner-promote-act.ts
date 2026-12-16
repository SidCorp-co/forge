// The owner's go to promote a landed release, given in chat (ISS-1724, FB-1029, REQ-125): a release
// that landed on a branch production does not deploy from waits to be reviewed and promoted, and no
// door a room could call took the owner's word for it (`release_decision` is a support group's act,
// `release.approve` applies to a release awaiting approval, `release.confirmDeploy` to a deploy parked
// on a confirm). The act records the go on the release itself, citing the owner's own message by id,
// thread and group, and naming each criterion the release carries with its standing at that moment;
// the release's wait then turns to the record of the deploy that follows
// (`release-batch/release-view.ts:landedTurn`). Who wrote the message is the chat server's record
// (`owner-forge-act.ts:ownerOfMessage`); his own account must hold releases.approve. A release that
// does not read landed (its state is said), one a master settled as served, and one already promoted
// are refused by name with nothing recorded.

import type { SupportForgeActRequest } from '@forge/contracts/support-channel';
import { actorFor, permissionRefusalFor, projectResource } from '../permissions/index.js';
import { releaseRunsByVersion } from '../pipeline/index.js';
import {
  listReleases,
  parseReleaseVersion,
  readRelease,
  readReleaseStanding,
  recordReleasePromotion,
} from '../release-batch/index.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';

/** Record, as `at.userId`, the go to promote the landed release `input.item`, citing the message it rests on. */
export async function promoteAsOwner(
  input: SupportForgeActRequest,
  cited: { message: string; thread: string; rid: string },
  at: { projectId: string; userId: string },
): Promise<OpsOutcome<{ key: string; recorded: string }>> {
  const refused = await permissionRefusalFor(
    actorFor(at.userId),
    'releases.approve',
    projectResource(at.projectId),
    'promoting a release',
  );
  if (refused) {
    return {
      ok: false,
      refusals: [
        {
          code: refused.code,
          path: '/act',
          detail: `${refused.detail}. A release's promotion is the owner's or a release approver's own word: nothing was recorded; tell them who may give it, here in their own message or on the release's page`,
        },
      ],
    };
  }
  const version = input.item;
  const known = parseReleaseVersion(version)
    ? (await listReleases(at.projectId, null)).releases.find((r) => r.version === version)
    : undefined;
  if (!known) {
    return no(
      'SUPPORT_RELEASE_VERSION_AMBIGUOUS',
      '/item',
      `${version} names no one release of this project: item is the release's whole version as its page shows it (MAJOR.MINOR.PATCH, e.g. 3.36.738), so read the project's releases and name the one he meant. Nothing was recorded`,
    );
  }
  if (known.state !== 'landed') {
    return no(
      'SUPPORT_RELEASE_PROMOTE_NOT_LANDED',
      '/item',
      `release ${version} reads \`${known.state}\`, not \`landed\`: only a release whose work landed on a branch production does not deploy from is promoted by this act${known.state === 'awaiting_approval' || known.state === 'draft' ? ' (a release awaiting its approval takes his go with release_decision or release.approve; a draft is cut first)' : ''}. Nothing was recorded; say what state it is in, never that it was promoted`,
    );
  }
  const [run] = await releaseRunsByVersion(at.projectId, version);
  const standing = readReleaseStanding(run?.metadata);
  if (standing.settled) {
    return no(
      'SUPPORT_RELEASE_PROMOTE_SETTLED',
      '/item',
      `release ${version} was settled as ${standing.settled.kind} (${standing.settled.why}): production already serves its work, so nothing is promoted. Nothing was recorded`,
    );
  }
  if (standing.promoted) {
    return no(
      'SUPPORT_RELEASE_PROMOTE_ALREADY',
      '/item',
      `release ${version} was promoted on his go at ${standing.promoted.at} (message ${standing.promoted.cited.message}): it is recorded once, and what it waits on now is the record of its deploy. Nothing was recorded again`,
    );
  }
  const detail = await readRelease(at.projectId, version, null);
  const carried = detail.issueCriteria.flatMap((i) =>
    i.criteria.map((c) => ({
      issue: i.key,
      n: c.n,
      standing: c.standing,
      proven: c.proven,
    })),
  );
  const promoted = { actor: at.userId, at: new Date().toISOString(), cited, carried };
  if (!(await recordReleasePromotion({ projectId: at.projectId, version, promoted }))) {
    return no(
      'SUPPORT_RELEASE_PROMOTE_ALREADY',
      '/item',
      `release ${version} was promoted by another go while this one was read: read its page again. Nothing was recorded again`,
    );
  }
  const unproven = carried
    .filter((c) => !c.proven)
    .map((c) => `${c.issue} c${c.n} (${c.standing})`);
  return {
    ok: true,
    value: {
      key: version,
      recorded: `his go to promote ${version}, citing message ${cited.message}; it carries ${carried.length} criteria${unproven.length > 0 ? `, ${unproven.length} not proven: ${unproven.join(', ')}` : ', all proven'}`,
    },
  };
}

// A draft declared live at the standing door (ISS-1864, ISS-2204): what the declaration records, what
// it closed under which version, and what the roster carried that its caller reads first.

import { issueDisplayIds } from '../issues/index.js';
import { isRefusal } from '../lib/refusal.js';
import { releaseHoldsOf } from './hold.js';
import {
  criteriaOwedSentence,
  draftOwesCriteria,
  issuesWithoutCriteria,
  noCriteriaWay,
} from './record-no-criteria.js';
import { recordPerformedRelease } from './recorded.js';
import { reasonOf, refuseRelease } from './refuse.js';
import type { ReleaseStandingResult } from './release-standing.js';
import { type ReleaseStandingBody, STANDING_BODY_HINT } from './release-standing-body.js';
import { recordShippedIn } from './shipped-in.js';
import { shippedVersions } from './shipped-versions.js';
import { givenVersionOrRefuse } from './version-store.js';

/** What each roster issue carries that a live declaration closes over: its recorded release hold, and a lack of criteria. Read before the write. */
async function rosterNotes(
  issueIds: readonly string[],
): Promise<NonNullable<ReleaseStandingResult['recorded']>['notes']> {
  const [holds, bare, keys] = await Promise.all([
    releaseHoldsOf(issueIds),
    issuesWithoutCriteria(issueIds),
    issueDisplayIds([...issueIds]),
  ]);
  const key = (id: string) => keys.get(id) ?? id;
  return [
    ...[...holds].map(([id, h]) => ({
      issueId: id,
      key: key(id),
      kind: 'hold' as const,
      says: `${key(id)} carries a recorded hold (${h.code}): ${h.reason} Declaring live closes it as shipped regardless.`,
    })),
    ...bare.map((id) => ({
      issueId: id,
      key: key(id),
      kind: 'no-criteria' as const,
      says: `${key(id)} holds no criterion, so the record cannot close it.`,
    })),
  ];
}

/**
 * A draft release has no cut and no run to carry a standing (ISS-1864). Declared live, it is recorded
 * as the release production already serves, on the agent's word and under the version the draft
 * wears: its roster closes into that release, so the draft stops waiting on the master. Any other
 * decision needs a run and is refused by name.
 */
export async function declareDraftLive(args: {
  projectId: string;
  version: string;
  userId: string;
  body: ReleaseStandingBody;
  issueIds: string[];
  production: boolean;
}): Promise<ReleaseStandingResult> {
  const { projectId, version, userId, body } = args;
  // no production, and an earlier release already records every issue: what holds the draft open is
  // criteria no record can wait for, so each refusal here says that (ISS-1880)
  const owed = args.production ? null : await draftOwesCriteria(projectId, args.issueIds);
  if (body.decision !== 'live') {
    if (owed) {
      throw refuseRelease(
        'RELEASE_STANDING_DRAFT',
        `Release ${version} is a draft with no cut and no run, so a \`${body.decision}\` decision has nothing to be written on. ${await criteriaOwedSentence(owed)}`,
        '/decision',
      );
    }
    throw refuseRelease(
      'RELEASE_STANDING_DRAFT',
      `Release ${version} is a draft with no cut and no run, so a \`${body.decision}\` decision has nothing to be written on: a draft whose work production already serves is declared \`live\` (${STANDING_BODY_HINT}), and one with work still to ship is cut.`,
      '/decision',
    );
  }
  // no production environment: nothing production serves exists to declare live (ISS-2188)
  if (owed) {
    throw refuseRelease('RELEASE_LIVE_NO_PRODUCTION', await criteriaOwedSentence(owed));
  }
  if (!args.production) {
    const bare = await issuesWithoutCriteria(args.issueIds);
    // an issue with no criteria is what holds such a draft open: its record closed nothing (ISS-1880)
    const way =
      bare.length > 0
        ? ` ${await noCriteriaWay(bare)} Once it closes the draft is settled by the record.`
        : '';
    throw refuseRelease(
      'RELEASE_LIVE_NO_PRODUCTION',
      `This project declares no production environment, so no release of it is declared live there: nothing is served that a live declaration could name. Declare production in the project document, or record the release (POST /api/projects/${projectId}/release-records), which reads it as released, not deployed.${way}`,
    );
  }
  // read before anything is written: what the roster carries, and the release each carried issue belongs to
  const notes = await rosterNotes(args.issueIds);
  const carried = body.carried ?? [];
  for (const c of carried) {
    if (!args.issueIds.includes(c.issueId) || c.version === version) {
      throw refuseRelease(
        'RELEASE_STANDING_SHAPE',
        `\`carried\` names ${c.issueId} under ${c.version}: it must be an issue of ${version}'s roster and a release other than ${version}.`,
        '/carried',
      );
    }
    if ((await shippedVersions(projectId, c.version)).length === 0) {
      throw refuseRelease(
        'RELEASE_SHIPPED_IN_UNKNOWN',
        `No release ${c.version} shipped on this project, so ${c.issueId} cannot be recorded under it. Write that release first (POST /api/projects/${projectId}/release-records with its version and the issues it carried), then declare again; nothing was written.`,
        '/carried',
      );
    }
  }
  const carriedIds = new Set(carried.map((c) => c.issueId));
  const rest = args.issueIds.filter((id) => !carriedIds.has(id));
  const account = `Declared live at the release standing door: ${body.why}\n\nEvidence: ${body.evidence}`;
  const closedUnder: NonNullable<ReleaseStandingResult['recorded']>['closedUnder'] = [];
  const keys = await issueDisplayIds(args.issueIds);
  const keyOf = (id: string) => keys.get(id) ?? id;
  const closed: string[] = [];
  const failed: { id: string; reason: string }[] = [];
  let runId = '';
  // a draft has no cut and so no promotion to wait on: the record is the performed release, not a promotion's
  if (rest.length > 0) {
    const done = await recordPerformedRelease({
      projectId,
      userId,
      issueIds: rest,
      version: givenVersionOrRefuse(version),
      account,
    });
    runId = done.runId;
    closed.push(...done.closed);
    failed.push(...done.failed);
    for (const id of done.closed) {
      closedUnder.push({ issueId: id, key: keyOf(id), version: done.version, runId: done.runId });
    }
  }
  for (const c of carried) {
    try {
      const r = await recordShippedIn({
        projectId,
        issueId: c.issueId,
        version: c.version,
        evidence: `declared live under ${version} and carried by ${c.version}: ${body.why}; ${body.evidence}`,
        userId,
      });
      if (r.closed) {
        closed.push(c.issueId);
        closedUnder.push({
          issueId: c.issueId,
          key: keyOf(c.issueId),
          version: c.version,
          runId: r.runId,
        });
        runId ||= r.runId;
      }
    } catch (err) {
      if (!isRefusal(err)) throw err;
      failed.push({ id: c.issueId, reason: reasonOf(err) });
    }
  }
  return {
    version,
    standing: { settled: null, hold: null, promoted: null },
    recorded: { runId, closed, failed, closedUnder, notes },
  };
}

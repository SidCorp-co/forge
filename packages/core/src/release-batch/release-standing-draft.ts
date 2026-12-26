// A draft declared live at the standing door (ISS-1864, ISS-2204): what the declaration records, what
// it closed under which version, and what the roster carried that its caller reads first.

import { and, inArray, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';
import { issueDisplayIds, listCriteriaOf } from '../issues/index.js';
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

type RosterNote = NonNullable<ReleaseStandingResult['recorded']>['notes'][number];

const UNMET = new Set(['fail', 'short']);

/**
 * Each roster issue's criteria by their newest verdict (a close's left out, as a release reads them):
 * one failing or short, and one never judged, named before the write (ISS-2204 c2). A skipped
 * newest verdict is a watch and holds nothing, so it is not named.
 */
async function criteriaNotes(
  issueIds: readonly string[],
  key: (id: string) => string,
): Promise<RosterNote[]> {
  if (issueIds.length === 0) return [];
  // one already `closed` is carried as it stands, never closed again, so it owes no note
  const open = (
    await db
      .select({ id: issues.id })
      .from(issues)
      .where(and(inArray(issues.id, [...issueIds]), ne(issues.status, 'closed')))
  ).map((r) => r.id);
  const held = await listCriteriaOf(db, open, true);
  return open.flatMap((id) => {
    const criteria = held.get(id) ?? [];
    const unmet = criteria.filter((c) => c.latest && UNMET.has(c.latest.verdict));
    const unjudged = criteria.filter((c) => !c.latest);
    const notes: RosterNote[] = [];
    if (unmet.length > 0) {
      const each = unmet.map((c) => `c${c.n} (${c.latest?.verdict})`).join(', ');
      notes.push({
        issueId: id,
        key: key(id),
        kind: 'unmet',
        says: `${key(id)} has ${unmet.length === 1 ? 'a criterion' : 'criteria'} judged unmet by ${unmet.length === 1 ? 'its' : 'their'} newest verdict: ${each}. The record cannot close it over that; it stays open until the criterion passes or is moved out.`,
      });
    }
    if (unjudged.length > 0) {
      const each = unjudged.map((c) => `c${c.n}`).join(', ');
      notes.push({
        issueId: id,
        key: key(id),
        kind: 'unjudged',
        says: `${key(id)} has ${unjudged.length === 1 ? 'a criterion' : 'criteria'} never judged: ${each}. Declaring live records it with ${unjudged.length === 1 ? 'that criterion' : 'them'} unproven.`,
      });
    }
    return notes;
  });
}

/** What each roster issue carries that a live declaration closes over: its recorded release hold, its criteria unmet or never judged, and a lack of criteria. Read before the write. */
async function rosterNotes(issueIds: readonly string[]): Promise<RosterNote[]> {
  const [holds, bare, keys] = await Promise.all([
    releaseHoldsOf(issueIds),
    issuesWithoutCriteria(issueIds),
    issueDisplayIds([...issueIds]),
  ]);
  const key = (id: string) => keys.get(id) ?? id;
  const open = issueIds.filter((id) => !bare.includes(id));
  const criteria = await criteriaNotes(open, key);
  return [
    ...[...holds].map(([id, h]) => ({
      issueId: id,
      key: key(id),
      kind: 'hold' as const,
      says: `${key(id)} carries a recorded hold (${h.code}): ${h.reason} Declaring live closes it as shipped regardless.`,
    })),
    ...criteria,
    ...bare.map((id) => ({
      issueId: id,
      key: key(id),
      kind: 'no-criteria' as const,
      says: `${key(id)} holds no criterion, so the record cannot close it.`,
    })),
  ];
}

export async function declareDraftLive(args: {
  projectId: string;
  version: string;
  userId: string;
  body: ReleaseStandingBody;
  issueIds: string[];
  production: boolean;
}): Promise<ReleaseStandingResult> {
  const { projectId, version, userId, body } = args;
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
  if (owed) {
    throw refuseRelease('RELEASE_LIVE_NO_PRODUCTION', await criteriaOwedSentence(owed));
  }
  if (!args.production) {
    const bare = await issuesWithoutCriteria(args.issueIds);
    const way =
      bare.length > 0
        ? ` ${await noCriteriaWay(bare)} Once it closes the draft is settled by the record.`
        : '';
    throw refuseRelease(
      'RELEASE_LIVE_NO_PRODUCTION',
      `This project declares no production environment, so no release of it is declared live there: nothing is served that a live declaration could name. Declare production in the project document, or record the release (POST /api/projects/${projectId}/release-records), which reads it as released, not deployed.${way}`,
    );
  }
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

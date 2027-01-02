// A draft declared live at the standing door (ISS-1864, ISS-2204): what the declaration records, what
// it closed under which version, and what the roster carried that its caller reads first.

import { and, inArray, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';
import {
  accountActor,
  DRAFT_DROPPED,
  issueDisplayIds,
  listCriteriaOf,
  recordActivityTx,
  waitingIssueIds,
} from '../issues/index.js';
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

async function criteriaNotes(
  issueIds: readonly string[],
  key: (id: string) => string,
): Promise<RosterNote[]> {
  if (issueIds.length === 0) return [];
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
    const way = owed
      ? await criteriaOwedSentence(owed)
      : `A draft whose work production already serves is declared \`live\` (${STANDING_BODY_HINT}); one with work still to ship is cut, or held.`;
    throw refuseRelease(
      'RELEASE_STANDING_DRAFT',
      `Release ${version} is a draft with no cut and no run, so a \`${body.decision}\` decision has nothing to be written on. A draft takes \`hold\`, \`lift\` and \`live\`. ${way}`,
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
      `This project declares no production environment, so no release of it is declared live there: nothing is served that a live declaration could name. Declare production in the project document, or record the release (POST /api/projects/${projectId}/release-records), which reads it as released, not deployed. Where some or all of its issues shipped under another version, record each under the one that shipped it (POST /api/projects/${projectId}/shipped-in-records with its issueId, version and evidence); where an earlier release already records an issue's landing, drop it from this draft with \`{ "decision": "drop", "issueIds": [...], "why": "..." }\`, which settles it until it lands again.${way}`,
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
    if (c.version !== null && (await shippedVersions(projectId, c.version)).length === 0) {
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
  const unshipped: { issueId: string; key: string }[] = [];
  const settled: { issueId: string; key: string }[] = [];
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
        evidence: `declared live under ${version} and ${c.version === null ? 'held by no shipped release' : `carried by ${c.version}`}: ${body.why}; ${body.evidence}`,
        userId,
      });
      if (r.version === null) {
        const waits = (await waitingIssueIds(projectId)).includes(c.issueId);
        (waits ? unshipped : settled).push({ issueId: c.issueId, key: keyOf(c.issueId) });
      } else if (r.closed) {
        closed.push(c.issueId);
        closedUnder.push({
          issueId: c.issueId,
          key: keyOf(c.issueId),
          version: r.version,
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
    recorded: { runId, closed, failed, closedUnder, unshipped, settled, notes },
  };
}

/**
 * Take members off a draft they should not be on (ISS-2276 c8): each drop is written on the issue's
 * record with its reason, and no draft, sweep or cut takes the issue again until it lands again
 * (`waiting-for-release.ts:droppedFromDraftSql`). Refused whole, writing nothing, where one named
 * issue is not on this draft.
 */
export async function dropFromDraft(args: {
  projectId: string;
  version: string;
  userId: string;
  body: Extract<ReleaseStandingBody, { decision: 'drop' }>;
  issueIds: readonly string[];
}): Promise<{ issueId: string; key: string }[]> {
  const { version, body } = args;
  const named = [...new Set(body.issueIds)];
  const outside = named.filter((id) => !args.issueIds.includes(id));
  if (outside.length > 0) {
    throw refuseRelease(
      'RELEASE_DROP_NOT_ON_DRAFT',
      `\`issueIds\` names ${outside.join(', ')}, not on draft ${version}'s roster: a drop takes only an issue the draft lists. Read the draft on the release page and name its members; nothing was written.`,
      '/issueIds',
    );
  }
  const [keys, who] = await Promise.all([issueDisplayIds(named), accountActor(args.userId)]);
  const actor = {
    type: 'user' as const,
    id: args.userId,
    agency: 'agency' in who ? who.agency : ('agent' as const),
  };
  await db.transaction(async (tx) => {
    for (const id of named) {
      await recordActivityTx(tx, {
        issueId: id,
        actor,
        action: DRAFT_DROPPED,
        payload: { version, reason: body.why },
      });
    }
  });
  return named.map((id) => ({ issueId: id, key: keys.get(id) ?? id }));
}

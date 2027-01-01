// A cut whose head production builds is already tagged or shipped by a release before it (ISS-1616, ISS-1629).
//
// Nothing of a roster can ship under such a head: the commit the previous release tagged is the
// commit the cut would build, so the run would start, find nothing past its base, and end empty
// (sid-growth 0.49.0, 0.52.0, 0.54.0). The door refuses it by name before any run exists, naming
// the tag that holds the head. The previous release's tag is read from Forge's own rows; the head
// is read only where that release holds a tag, and a head nobody could read refuses nothing: the
// run's own range report reads it again, so an unread head is never taken for a tagged one.

import { and, desc, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memoizedPerId, rowsPerProject } from '../db/read-memo.js';
import { issues } from '../db/schema.js';
import { SHIPPED_IN_NONE } from '../issues/index.js';
import { readLandingBranches } from '../project-config/index.js';
import { refuseRelease } from './refuse.js';
import { releaseTagOf } from './release-tag-record.js';
import { shippedReleaseRuns } from './shipped-releases.js';
import { productionHead } from './sweep-head.js';

/**
 * Refuse the cut when the production head is a commit a shipped release already holds: the commit the
 * previous release tagged (ISS-1616), or, where the release MR merged first, the commit a shipped
 * release was verified serving (ISS-1629). In the second case the named issues' work is already on
 * production, so a cut would claim them into a new draft with nothing past the head to ship, leaving
 * the release that shipped them with an empty roster. Forge reads no commit to place them: the way on
 * is each issue's agent recording the release that shipped it, or a cut once new work has landed.
 */
async function landingTimes(issueIds: readonly string[]): Promise<Array<Date | null>> {
  if (issueIds.length === 0) return [];
  const at = await memoizedPerId('issueLandedAt', issueIds, async (ids) => {
    const rows = await db
      .select({ id: issues.id, at: issues.mergedAt })
      .from(issues)
      .where(inArray(issues.id, [...ids]));
    return new Map(rows.map((r) => [r.id, { at: r.at }]));
  });
  return issueIds.flatMap((id) => {
    const row = at.get(id);
    return row ? [row.at] : [];
  });
}

/** Whether every issue landed (merged mark) at or before `cutAt`: its work is in the release cut then. */
async function landedBy(issueIds: readonly string[], cutAt: Date): Promise<boolean> {
  const at = await landingTimes(issueIds);
  return (
    at.length > 0 &&
    at.length === issueIds.length &&
    at.every((t) => t !== null && t.getTime() <= cutAt.getTime())
  );
}

export async function landedAfter(issueIds: readonly string[], cutAt: Date): Promise<boolean> {
  const at = await landingTimes(issueIds);
  return at.length > 0 && at.every((t) => t !== null && t.getTime() > cutAt.getTime());
}

/** Every issue here is recorded as shipped in no release since its newest landing (ISS-2279 c29). */
export async function recordedInNoRelease(issueIds: readonly string[]): Promise<boolean> {
  if (issueIds.length === 0) return false;
  // one statement a read for every project's draft, as the landing times are read
  const held = await memoizedPerId('issueRecordedInNoRelease', issueIds, async (ids) => {
    const rows = (await db.execute(sql`
      SELECT i.id::text AS id, EXISTS (
               SELECT 1 FROM activity_log a
                WHERE a.issue_id = i.id AND a.action = ${SHIPPED_IN_NONE}
                  AND a.created_at >= coalesce(i.merged_at, '-infinity'::timestamptz)) AS recorded
        FROM issues i WHERE i.id IN (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})`)) as unknown as { id: string; recorded: boolean }[];
    return new Map(rows.map((r) => [r.id, { recorded: r.recorded }]));
  });
  return issueIds.every((id) => held.get(id)?.recorded === true);
}

/** The shipped release whose commit is the head a cut would carry, and how it holds it. */
export interface HeldHead {
  kind: 'tagged' | 'shipped';
  version: string;
  cutAt: Date;
  /** The tag's name where the release tagged the head. */
  tagName: string | null;
  headWord: string;
  head: { sha: string; branch: string };
}

/** The newest landing Forge recorded on a project: its commit and when the merge was marked. */
interface NewestLanding {
  projectId: string;
  sha: string;
  at: Date;
}

/** Each asked project's newest landing, in one statement however many a read weighs (ISS-1645, ISS-774). */
async function newestLandingOf(projectId: string): Promise<NewestLanding | null> {
  const rows = await rowsPerProject(
    'newestLanding',
    projectId,
    (ids) =>
      db
        .selectDistinctOn([issues.projectId], {
          projectId: issues.projectId,
          sha: issues.mergedCommitSha,
          at: issues.mergedAt,
        })
        .from(issues)
        .where(
          and(
            inArray(issues.projectId, [...ids]),
            isNotNull(issues.mergedCommitSha),
            isNotNull(issues.mergedAt),
          ),
        )
        .orderBy(issues.projectId, desc(issues.mergedAt)),
    (r) => r.projectId,
  );
  const row = rows[0];
  return row?.sha && row.at ? { projectId, sha: row.sha.toLowerCase(), at: row.at } : null;
}

/**
 * How the head a cut would carry is read. `host` asks the source host (the cut door, a write).
 * `records` answers from Forge's own rows and asks nobody (a read a person opens, ISS-774: owner,
 * 2026-10-29, a read path never calls the source host): the head is the release's own commit until a
 * landing is marked after the release was cut, and that landing's commit once one is. A head moved by
 * a push Forge was never told of reads as still held, which the door then refuses by name.
 */
export type HeadReading = 'host' | 'records';

/** The head a cut would carry, read the way `reading` says, or null where none can be named. */
async function headOf(
  projectId: string,
  reading: HeadReading,
  landing: boolean,
  known: {
    previous: { commit: string; cutAt: Date };
    on: string | null;
    promoted: string | null;
    defaultBranch: string | null;
  },
): Promise<{ sha: string; branch: string } | null> {
  if (reading === 'host') {
    const head = await productionHead.read(projectId, landing ? 'landing' : 'production');
    return 'why' in head ? null : head;
  }
  const branch = landing ? known.defaultBranch : (known.promoted ?? known.defaultBranch);
  if (!branch) return null;
  const newest = await newestLandingOf(projectId);
  const sha =
    newest && newest.at.getTime() > known.previous.cutAt.getTime()
      ? newest.sha
      : (known.on ?? known.previous.commit).toLowerCase();
  return { sha, branch };
}

/**
 * The release that already holds the head a cut now would carry, or null: the one read the cut door
 * refuses by and a draft's standing names its wait by (ISS-1645), so a draft never names a cut the
 * door would refuse.
 */
export async function headHeldBy(
  projectId: string,
  reading: HeadReading = 'host',
): Promise<HeldHead | null> {
  const shipped = await shippedReleaseRuns(projectId);
  const previous = shipped.at(-1);
  if (!previous) return null;
  // the shipped read already carries the run's record: no statement of its own per project (ISS-1645)
  const tag = releaseTagOf(previous.tagRecord);
  const tagged = tag && (tag.state === 'tagged' || tag.state === 'owed') ? tag : null;
  const on = tagged?.on ?? tagged?.commit ?? null;
  // ISS-1808: where the release itself promotes landing into production, the production branch sits on
  // the last release's tag until the next release promotes into it, so the head the cut would carry is
  // the landing branch's. A project with no promotion reads the production branch as before.
  const { promoted, defaultBranch } = await readLandingBranches(projectId);
  const landing = promoted !== null && defaultBranch !== null && promoted !== defaultBranch;
  const head = await headOf(projectId, reading, landing, { previous, on, promoted, defaultBranch });
  if (!head) return null;
  const headWord = landing
    ? `The head the release would promote into \`${promoted}\`, ${head.sha.slice(0, 7)} of the landing branch \`${head.branch}\``
    : `The head production builds, ${head.sha.slice(0, 7)} of \`${head.branch}\``;
  if (tagged && on !== null && head.sha === on) {
    return {
      kind: 'tagged',
      version: previous.version,
      cutAt: previous.cutAt,
      tagName: tagged.name,
      headWord,
      head,
    };
  }
  const holder = [...shipped].reverse().find((r) => r.commit === head.sha);
  if (!holder) return null;
  return {
    kind: 'shipped',
    version: holder.version,
    cutAt: holder.cutAt,
    tagName: null,
    headWord,
    head,
  };
}

export async function assertHeadNotTagged(
  projectId: string,
  issueIds: readonly string[] = [],
): Promise<void> {
  const held = await headHeldBy(projectId);
  if (!held) return;
  if (await landedBy(issueIds, held.cutAt))
    throw allLiveRefusal(projectId, held.version, held.head, issueIds.length);
  const record = (await landedAfter(issueIds, held.cutAt))
    ? `Every issue it names is marked landed after ${held.version} was cut, so a record on ${held.version} is refused: one that changed no code is recorded as shipped in no release, POST /api/projects/${projectId}/shipped-in-records { issueId, version: null, evidence }, which takes it off the draft; one whose commit ${held.version} holds first dates its mark at the landing (\`landedAt\`), then is recorded there with version: "${held.version}".`
    : `Where a roster issue's work is in ${held.version}, its agent records it: POST /api/projects/${projectId}/shipped-in-records { issueId, version: "${held.version}", evidence }.`;
  if (held.kind === 'tagged') {
    throw refuseRelease(
      'RELEASE_HEAD_ALREADY_TAGGED',
      `${held.headWord}, is already tagged \`${held.tagName}\` by the release before this one (${held.version}), so a release cut now has nothing past it to ship and no run was started. ${record} Otherwise land the work this roster waits on, then cut again.`,
    );
  }
  throw refuseRelease(
    'RELEASE_HEAD_ALREADY_SHIPPED',
    `${held.headWord}, is the commit release ${held.version} already shipped, so a release cut now has nothing past it to ship and no run was started; the issues this call names would be claimed into a new draft and ${held.version} would stay without them. ${record} Otherwise land the work this roster waits on, then cut again.`,
  );
}

function allLiveRefusal(
  projectId: string,
  v: string,
  head: { sha: string; branch: string },
  n: number,
) {
  return refuseRelease(
    'RELEASE_HEAD_ALREADY_TAGGED',
    `Every issue this cut names (${n}) landed at or before ${v}, which production already serves at ${head.sha.slice(0, 7)} of \`${head.branch}\`, so there is nothing to cut and no run was started, and landing more work would not change that. Record them on ${v} in one call: POST /api/projects/${projectId}/releases/${v}/roster-corrections { issueIds, reason, evidence }.`,
  );
}

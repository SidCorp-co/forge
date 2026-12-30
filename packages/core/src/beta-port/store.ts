// What the beta port reads and writes in this instance's own DB (ISS-923): its pairs, which it owns,
// and the dev side it reads: the twin projects by slug, and the issues a pair or a first line names.
// Nothing beta answers is stored here but the pair's own bookkeeping.

import type { LandingArtifact, ReadPaths } from '@forge/contracts/landing-artifacts';
import { and, asc, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { betaPortCopies, betaPortPairs, issues, projects } from '../db/schema.js';
import { activeIssuePrefix } from '../issues/index.js';
import { orgKnowledgeCreatedAt } from '../knowledge/index.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { runWearingVersion, shippedReleasesOf } from '../pipeline/index.js';

export interface DevTwin {
  id: string;
  slug: string;
  createdBy: string;
  prefix: string | null;
}

export interface DevIssue {
  id: string;
  key: string;
  status: string;
}

/** A dev issue's release note, as its row holds it. */
export interface DevReleaseNote {
  section: string;
  userFacing: string;
  technical?: string | null | undefined;
}

/** A dev issue as a mirror reads it: where its work landed, when it did, and its release note. */
export interface MirroredDevIssue extends DevIssue {
  mergedLanding: string | null;
  mergedCommitSha: string | null;
  mergedAt: Date | null;
  releaseNotes: DevReleaseNote | null;
  /** What the tracker holds on whether it delivers or records (`markers.ts:deliveryClassOf`). */
  category: string | null;
  mergedPaths: ReadPaths | null;
  mergedArtifacts: LandingArtifact[] | null;
}

/** The release that shipped a dev issue: the version it shipped as, and its commit where it names one. */
export interface DevRelease {
  version: string;
  commit: string | null;
}

export interface Pair {
  betaIssueId: string;
  betaKey: string;
  /** The dev issue of a twin; null on a pair ported as Feedback. */
  devIssueId: string | null;
  /** The Feedback item the beta issue was ported as (ISS-982); null on a twin. */
  devFeedbackId: string | null;
  /** The triage outcome of a Feedback pair already commented on beta. */
  feedbackTold: string | null;
  /** The dev status whose move beta took; never one it refused. */
  lastMirroredStatus: string | null;
  /** The dev status last tried, taken or not; null on a pair tried under the old rule. */
  lastTriedStatus: string | null;
  /** The beta status beta stood at after that try. */
  betaReached: string | null;
  /** The refusal a close by release met that was commented on beta, so it is commented once; null before. */
  closeRefused: string | null;
  /** Why a Feedback pair's follow is held, as commented on beta; null where it is not held. */
  followHeld: string | null;
}

/** The slug of the org knowledge entry holding the owner's ruling: its creation is the cutoff. */
export const RULING_SLUG = 'beta-issues-are-worked-on-dev';

/**
 * When the owner ruled that beta issues are worked on dev: the creation of the ruling's entry in
 * the knowledge of the org `projectId` belongs to, read at every fire; null where it holds none.
 */
export function rulingCutoff(projectId: string): Promise<Date | null> {
  return orgKnowledgeCreatedAt(projectId, RULING_SLUG);
}

/** The live dev project carrying each slug exactly: a twin is never guessed. */
export async function devTwinsBySlug(slugs: readonly string[]): Promise<Map<string, DevTwin>> {
  if (slugs.length === 0) return new Map();
  const rows = await db
    .select({ id: projects.id, slug: projects.slug, createdBy: projects.createdBy })
    .from(projects)
    .where(and(inArray(projects.slug, [...slugs]), isNull(projects.archivedAt)));
  const twins = new Map<string, DevTwin>();
  for (const row of rows) {
    twins.set(row.slug, { ...row, prefix: await activeIssuePrefix(row.id) });
  }
  return twins;
}

/** The twin's issues whose first line could name a beta issue: it says forge-beta, or holds a uuid. */
export async function devFirstLines(twin: DevTwin): Promise<(DevIssue & { firstLine: string })[]> {
  const firstLine = sql<string>`split_part(coalesce(${issues.description}, ''), E'\\n', 1)`;
  const rows = await db
    .select({ id: issues.id, issSeq: issues.issSeq, status: issues.status, firstLine })
    .from(issues)
    .where(
      and(
        eq(issues.projectId, twin.id),
        sql`(${firstLine} ILIKE '%forge-beta%' OR ${firstLine} ~* '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')`,
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    key: formatIssueRef(twin.prefix, r.issSeq),
    status: r.status,
    firstLine: r.firstLine,
  }));
}

/** The dev issues of a twin by id, with their keys and where their work landed. */
export async function devIssuesById(
  twin: DevTwin,
  ids: readonly string[],
): Promise<Map<string, MirroredDevIssue>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: issues.id,
      issSeq: issues.issSeq,
      status: issues.status,
      mergedLanding: issues.mergedLanding,
      mergedCommitSha: issues.mergedCommitSha,
      mergedAt: issues.mergedAt,
      releaseNotes: issues.releaseNotes,
      category: issues.category,
      mergedPaths: issues.mergedPaths,
      mergedArtifacts: issues.mergedArtifacts,
    })
    .from(issues)
    .where(inArray(issues.id, [...ids]));
  return new Map(
    rows.map(({ issSeq, ...r }) => [r.id, { ...r, key: formatIssueRef(twin.prefix, issSeq) }]),
  );
}

/** The pair of each beta issue that has one. */
export async function pairsOf(betaIssueIds: readonly string[]): Promise<Map<string, Pair>> {
  if (betaIssueIds.length === 0) return new Map();
  const rows = await db
    .select({
      betaIssueId: betaPortPairs.betaIssueId,
      betaKey: betaPortPairs.betaKey,
      devIssueId: betaPortPairs.devIssueId,
      devFeedbackId: betaPortPairs.devFeedbackId,
      feedbackTold: betaPortPairs.feedbackTold,
      lastMirroredStatus: betaPortPairs.lastMirroredStatus,
      lastTriedStatus: betaPortPairs.lastTriedStatus,
      betaReached: betaPortPairs.betaReached,
      closeRefused: betaPortPairs.closeRefused,
      followHeld: betaPortPairs.followHeld,
    })
    .from(betaPortPairs)
    .where(inArray(betaPortPairs.betaIssueId, [...betaIssueIds]));
  return new Map(rows.map((r) => [r.betaIssueId, r]));
}

/** Record a pair once; a second write for the same beta issue changes nothing. */
export async function recordPair(pair: Pair & { betaProjectSlug: string }): Promise<void> {
  await db
    .insert(betaPortPairs)
    .values(pair)
    .onConflictDoNothing({ target: betaPortPairs.betaIssueId });
}

/**
 * One try of a dev status onto a pair's beta issue: the status tried, the beta status beta stood at
 * after it, and, where beta took the move, that status as mirrored. A try beta did not take leaves
 * the mirrored status as it was, unless it named this same dev status, which beta never took. A close
 * whose refusal was commented on beta records it (`closeRefused`), so it is commented once.
 */
export async function recordTry(args: {
  betaIssueId: string;
  tried: string;
  reached: string;
  taken: boolean;
  closeRefused?: string;
}): Promise<void> {
  await db
    .update(betaPortPairs)
    .set({
      ...(args.closeRefused ? { closeRefused: args.closeRefused } : {}),
      lastTriedStatus: args.tried,
      betaReached: args.reached,
      lastMirroredStatus: args.taken
        ? args.tried
        : sql`nullif(${betaPortPairs.lastMirroredStatus}, ${args.tried})`,
      at: new Date(),
    })
    .where(eq(betaPortPairs.betaIssueId, args.betaIssueId));
}

/** The commit a release's run names: a batch's finish, else a record's own; null where it names none. */
function releaseCommitOf(meta: Record<string, unknown>): string | null {
  const finish = meta.finish;
  const finished =
    typeof finish === 'object' && finish !== null
      ? (finish as Record<string, unknown>).commit
      : undefined;
  const commit = typeof finished === 'string' ? finished : meta.commit;
  return typeof commit === 'string' && commit.trim() !== '' ? commit.trim() : null;
}

/**
 * The release that shipped a closed dev issue, as every reader of it names one
 * (`pipeline/release-runs.ts:shippedReleasesOf`: the latest shipped release carrying it, none where a
 * reopen withdrew it), with the commit its run names; null where no shipped release carries it.
 */
export async function devReleaseOf(twin: DevTwin, issueId: string): Promise<DevRelease | null> {
  const shipped = (await shippedReleasesOf(twin.id, [issueId])).get(issueId);
  if (!shipped) return null;
  const run = await runWearingVersion(twin.id, shipped.version);
  return { version: shipped.version, commit: run ? releaseCommitOf(run.metadata) : null };
}

/** Record that a Feedback pair's triage outcome was commented on beta, so it is commented once. */
export async function recordTold(betaIssueId: string, told: string): Promise<void> {
  await db
    .update(betaPortPairs)
    .set({ feedbackTold: told, at: new Date() })
    .where(eq(betaPortPairs.betaIssueId, betaIssueId));
}

/**
 * The beta keys a dev issue was ported from, read from the pairs: the twin's own pair, and the pair
 * of every Feedback item (`feedbackIds`) whose triage routed to it. A key is never read from a title.
 */
export async function betaKeysOf(
  issueId: string,
  feedbackIds: readonly string[],
): Promise<string[]> {
  const rows = await db
    .select({ betaKey: betaPortPairs.betaKey })
    .from(betaPortPairs)
    .where(
      feedbackIds.length > 0
        ? or(
            eq(betaPortPairs.devIssueId, issueId),
            inArray(betaPortPairs.devFeedbackId, [...feedbackIds]),
          )
        : eq(betaPortPairs.devIssueId, issueId),
    );
  return [...new Set(rows.map((r) => r.betaKey))];
}

/**
 * The dev items a beta key names in a project's own words (ISS-1885): the Feedback or the issue a pair of
 * `betaKeys` on that project's beta slug was ported to. A key no pair holds names nothing here.
 */
export async function devItemsOfBetaKeys(
  projectSlug: string,
  betaKeys: readonly string[],
): Promise<{ betaKey: string; feedbackId: string | null; issueId: string | null }[]> {
  if (betaKeys.length === 0) return [];
  const rows = await db
    .select({
      betaKey: betaPortPairs.betaKey,
      feedbackId: betaPortPairs.devFeedbackId,
      issueId: betaPortPairs.devIssueId,
    })
    .from(betaPortPairs)
    .where(
      and(
        eq(betaPortPairs.betaProjectSlug, projectSlug),
        inArray(betaPortPairs.betaKey, [...betaKeys]),
      ),
    );
  return rows;
}

/** A pair whose dev issue may hold only its provenance line, with what its backfill writes as. */
export interface StubPair {
  betaIssueId: string;
  betaKey: string;
  betaProjectSlug: string;
  devIssueId: string;
  devKey: string;
  devProjectId: string;
  /** Whose project the dev issue is in: the port's actor on create, and the backfill's. */
  devProjectOwner: string;
  title: string;
  description: string | null;
}

/**
 * Every pair owing no recorded backfill whose dev description is one line opening with the
 * provenance prefix, oldest pair first: the candidates `isPortStub` then decides on exactly. A
 * description of more than one line was written with a body or edited, and is never read here.
 */
export async function stubPairCandidates(): Promise<StubPair[]> {
  const trimmed = sql`rtrim(coalesce(${issues.description}, ''), E' \t\r\n')`;
  const rows = await db
    .select({
      betaIssueId: betaPortPairs.betaIssueId,
      betaKey: betaPortPairs.betaKey,
      betaProjectSlug: betaPortPairs.betaProjectSlug,
      devIssueId: issues.id,
      issSeq: issues.issSeq,
      devProjectId: issues.projectId,
      devProjectOwner: projects.createdBy,
      title: issues.title,
      description: issues.description,
    })
    .from(betaPortPairs)
    .innerJoin(issues, eq(issues.id, betaPortPairs.devIssueId))
    .innerJoin(projects, eq(projects.id, issues.projectId))
    .where(
      and(
        isNull(betaPortPairs.bodyBackfilledAt),
        like(issues.description, 'Ported from forge-beta %'),
        sql`strpos(${trimmed}, E'\n') = 0`,
      ),
    )
    .orderBy(asc(betaPortPairs.createdAt), asc(betaPortPairs.betaIssueId));
  const prefixes = new Map<string, string | null>();
  const out: StubPair[] = [];
  for (const { issSeq, ...row } of rows) {
    if (!prefixes.has(row.devProjectId)) {
      prefixes.set(row.devProjectId, await activeIssuePrefix(row.devProjectId));
    }
    out.push({ ...row, devKey: formatIssueRef(prefixes.get(row.devProjectId) ?? null, issSeq) });
  }
  return out;
}

/** A dev issue's description as it stands now: read again right before a backfill writes over it. */
export async function devDescriptionOf(issueId: string): Promise<string | null> {
  const [row] = await db
    .select({ description: issues.description })
    .from(issues)
    .where(eq(issues.id, issueId))
    .limit(1);
  return row?.description ?? null;
}

/** Record a pair's body backfill as made by `fireId`, so it is never made again. */
export async function recordBackfill(betaIssueId: string, fireId: string): Promise<void> {
  await db
    .update(betaPortPairs)
    .set({ bodyBackfilledAt: new Date(), bodyBackfillFireId: fireId, at: new Date() })
    .where(eq(betaPortPairs.betaIssueId, betaIssueId));
}

/** Record why a Feedback pair's follow is held and commented on beta; null clears it once it is not. */
export async function recordHeld(betaIssueId: string, why: string | null): Promise<void> {
  await db
    .update(betaPortPairs)
    .set({ followHeld: why, at: new Date() })
    .where(eq(betaPortPairs.betaIssueId, betaIssueId));
}

/**
 * Record that a move the port made on a record-only dev issue was taken back: beta stands at
 * `reached`, which is also the status last tried and mirrored, so the delivering issue's own status
 * is tried afresh when it comes (`markers.ts:owesTry` reads a dev status other than this as owed).
 */
export async function recordCorrection(betaIssueId: string, reached: string): Promise<void> {
  await db
    .update(betaPortPairs)
    .set({
      lastTriedStatus: `corrected:${reached}`,
      lastMirroredStatus: null,
      betaReached: reached,
      closeRefused: null,
      at: new Date(),
    })
    .where(eq(betaPortPairs.betaIssueId, betaIssueId));
}

/** The beta comments and files already copied onto a beta issue's dev item, as `kind:betaRowId`. */
export async function copiedRowsOf(betaIssueId: string): Promise<Set<string>> {
  const rows = await db
    .select({ kind: betaPortCopies.kind, betaRowId: betaPortCopies.betaRowId })
    .from(betaPortCopies)
    .where(eq(betaPortCopies.betaIssueId, betaIssueId));
  return new Set(rows.map((r) => `${r.kind}:${r.betaRowId}`));
}

/** Record one beta comment, file or description as copied, so no fire copies it again; a second write changes nothing. */
export async function recordCopy(copy: {
  betaIssueId: string;
  betaRowId: string;
  kind: 'comment' | 'attachment' | 'description';
  devProjectId: string;
}): Promise<void> {
  await db
    .insert(betaPortCopies)
    .values(copy)
    .onConflictDoNothing({
      target: [betaPortCopies.kind, betaPortCopies.betaRowId],
    });
}

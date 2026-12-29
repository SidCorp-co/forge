// The release lists (ISS-1070): every release, those that can still wait on someone, the newest
// shipped, and the newest live, each read through one placing (`summariseChosen`) that weighs only
// the releases it returns. One release's record is `release-read.ts:readReleaseRecord`.

import type {
  ReleaseListResponse,
  ReleaseShippedResponse,
  ReleaseState,
  ReleaseSummary,
} from '@forge/contracts/releases';
import { RELEASE_ATTENTION_GROUPS } from '@forge/contracts/releases';
import { heldRead, inReadMemo, offerRead } from '../db/read-memo.js';
import { approvalRequired } from '../project-config/index.js';
import { readEndedRunHolds } from './ended-claims.js';
import { landingRecordsOf } from './landing-records.js';
import { fillCuts, readCuts, releaseLinesOf } from './release-cuts.js';
import {
  placeParts,
  productionOf,
  type ReleaseRoster,
  rosterOfParts,
  runParts,
  sharedFor,
  weighWentOut,
  wentOutParts,
} from './release-read.js';
import { type DraftPart, placeDraft, weighDraft } from './release-read-draft.js';
import { buildOfIssue, type Part, summaryOf } from './release-read-views.js';
import type { ViewerFacts } from './release-view.js';
import { rosterJudgedAt } from './roster-judgement.js';
import type { LineageRun } from './version-rule.js';
import { currentReleaseVersion, readLineage } from './version-store.js';

export async function listReleases(
  projectId: string,
  viewer: ViewerFacts | null,
  withHeld = false,
): Promise<ReleaseListResponse> {
  const { releases, current, required } = await summariseChosen(
    projectId,
    viewer,
    (all) => all,
    withHeld,
  );
  const counts = Object.fromEntries(
    RELEASE_ATTENTION_GROUPS.map((a) => [a, releases.filter((r) => r.attentionGroup === a).length]),
  ) as ReleaseListResponse['counts'];
  // A landing recorded before versioning stays listed after the project declares production; an
  // ended run still claiming gate issues is in no part's roster: it is named here with its act
  const [production, landings, endedRunHolds] = await Promise.all([
    productionOf(projectId, current),
    landingRecordsOf(projectId),
    readEndedRunHolds(projectId),
  ]);
  return { releases, counts, approvalRequired: required, production, landings, endedRunHolds };
}

/** Whether a release in `state` can still wait on someone: one shipped, failed or aborted waits on nobody (`release-view.ts:turnOf`). */
function mayStillWait(state: ReleaseState): boolean {
  switch (state) {
    case 'shipped':
    case 'failed':
    case 'aborted':
      return false;
    default:
      return true;
  }
}

/**
 * Every release that can still wait on someone, each summarised as the whole list summarises it:
 * what Needs you reads its release rows and decisions from. A release shipped, failed or aborted
 * waits on nobody, so weighing the hundreds a project has shipped was the read's cost and none of
 * its answer (ISS-1070).
 */
export async function listReleasesInPlay(
  projectId: string,
  viewer: ViewerFacts | null,
): Promise<Pick<ReleaseListResponse, 'releases'>> {
  const held = await heldChoice(projectId, 'inPlay');
  const { releases } = held
    ? await summariseListed(projectId, viewer, held.chosen, false, held.roster)
    : await summariseChosen(projectId, viewer, inPlayOf);
  return { releases };
}

const inPlayOf = (listed: Part[]): Part[] => listed.filter((p) => mayStillWait(p.state));

/** The releases that went out (shipped or landed on testing), newest first. */
const wentOut = (parts: readonly Part[]): Part[] =>
  parts
    .filter((p) => p.releasedAt !== null)
    .sort((a, b) => (b.releasedAt?.getTime() ?? 0) - (a.releasedAt?.getTime() ?? 0));

interface Chosen {
  parts: Part[];
  groupOf: (p: Part) => LineageRun[];
  current: string | null;
  required: boolean;
  draft: DraftPart | null;
}

/**
 * Every release placed, and those `choose` picks: a release is listed once, under the version its
 * last attempt wears; a version its roster went on from is one of that release's attempts, not a
 * release of its own (ADR 0011).
 */
async function chooseListed(
  projectId: string,
  choose: (listed: Part[]) => Part[],
): Promise<Chosen> {
  // the runs, the draft and the lineage are asked beside the approval rule and the current version,
  // never a wave after them (ISS-1070 r17)
  const requiredRead = approvalRequired(projectId);
  const [required, current, runs, draft, lineage] = await Promise.all([
    requiredRead,
    currentReleaseVersion(projectId),
    runParts(projectId, undefined, requiredRead),
    placeDraft(projectId),
    readLineage(projectId),
  ]);
  const placed = placeParts(releaseLinesOf(lineage), runs, draft);
  const parts = choose(placed.parts.filter((p) => p.continuedAs === null));
  return { parts, groupOf: placed.groupOf, current, required, draft };
}

/**
 * The releases `pick` takes of those that went out, newest first: every run is placed from the keys
 * its place reads, and only the picked are read whole (ISS-1070).
 */
async function chooseWentOut(
  projectId: string,
  pick: (wentOut: Part[]) => Part[],
): Promise<Chosen> {
  const [required, current] = await Promise.all([
    approvalRequired(projectId),
    currentReleaseVersion(projectId),
  ]);
  const [runs, draft, lineage] = await Promise.all([
    wentOutParts(projectId),
    placeDraft(projectId),
    readLineage(projectId),
  ]);
  const placed = placeParts(releaseLinesOf(lineage), runs, draft);
  const picked = pick(wentOut(placed.parts.filter((p) => p.continuedAs === null)));
  const parts = await weighWentOut(projectId, picked, required);
  return { parts, groupOf: placed.groupOf, current, required, draft };
}

const attemptsOfChosen = ({ parts, groupOf }: Chosen): string[] =>
  parts.flatMap((p) => groupOf(p).map((r) => r.id));

/**
 * The releases in play and those owing a live verdict, chosen once for the master's owed read, whose
 * release acts and live checks then read their facts over one roster: the same ids, so each fact is
 * one statement where the two parts each sent their own (ISS-2304).
 */
interface OwedRosters {
  inPlay: Promise<Chosen>;
  judged: Promise<Chosen>;
  /** Awaited by the facts alone, so what a part reads beside them is never asked a step later. */
  roster: Promise<ReleaseRoster>;
}

const owedRostersKey = (projectId: string) => `owedReleaseRosters:${projectId}`;

/** Offers the rosters to the rest of this read (`db/read-memo.ts:offerRead`), settled once they are read; outside a read's memo it offers nothing. */
export async function offerOwedReleaseRosters(
  projectId: string,
  now: Date = new Date(),
): Promise<void> {
  if (!inReadMemo()) return;
  const inPlay = chooseListed(projectId, inPlayOf);
  const judged = chooseWentOut(projectId, (out) => judgedOf(out, now));
  const roster = Promise.all([inPlay, judged]).then((chosen) => {
    const both = chosen.map((c) => rosterOfParts(c.parts, attemptsOfChosen(c)));
    return {
      issueIds: [...new Set(both.flatMap((r) => r.issueIds))],
      runIds: [...new Set(both.flatMap((r) => r.runIds))],
    };
  });
  await offerRead<OwedRosters>(owedRostersKey(projectId), async () => ({ inPlay, judged, roster }));
  // a reader reads alone where its choice failed, and throws its own failure there
  await roster.catch(() => undefined);
}

/** The held choice, or none where this read offered none or it failed. */
async function heldChoice(
  projectId: string,
  which: 'inPlay' | 'judged',
): Promise<{ chosen: Chosen; roster: Promise<ReleaseRoster> } | undefined> {
  const held = await heldRead<OwedRosters>(owedRostersKey(projectId));
  const chosen = await held?.[which].catch(() => undefined);
  return held && chosen ? { chosen, roster: held.roster } : undefined;
}

/**
 * The releases `choose` picks, summarised: every release is placed, and only the chosen are weighed,
 * the draft's gates and approval among them, so a read that shows a few never pays for the whole
 * list (ISS-1070).
 */
async function summariseChosen(
  projectId: string,
  viewer: ViewerFacts | null,
  choose: (listed: Part[]) => Part[],
  withHeld = false,
): Promise<{ releases: ReleaseSummary[]; current: string | null; required: boolean }> {
  return summariseListed(projectId, viewer, await chooseListed(projectId, choose), withHeld);
}

async function summariseListed(
  projectId: string,
  viewer: ViewerFacts | null,
  { parts, groupOf, current, required, draft }: Chosen,
  withHeld: boolean,
  roster?: Promise<ReleaseRoster>,
): Promise<{ releases: ReleaseSummary[]; current: string | null; required: boolean }> {
  // what the attempts name is asked beside the facts, and the cuts filled once those name the cutters
  const cuts = readCuts(projectId, parts, groupOf);
  // awaited below, where its failure is thrown; never an unhandled rejection meanwhile
  cuts.catch(() => undefined);
  // the draft's gates, naming and approval are read only where the draft is one of the chosen
  const [shared] = await Promise.all([
    sharedFor(
      projectId,
      parts,
      viewer,
      current,
      required,
      attemptsOfChosen({ parts, groupOf, current, required, draft }),
      withHeld,
      roster,
    ),
    draft && parts.includes(draft.part) ? weighDraft(projectId, draft.part) : null,
  ]);
  (await cuts)(shared.facts.cutters);
  return { releases: parts.map((p) => summaryOf(p, shared)), current, required };
}

/**
 * The releases `pick` takes of those that went out, newest first, summarised as the whole list
 * summarises them: only the picked are read whole and weighed, so a page showing the last few never
 * reads every run's record (ISS-1070).
 */
async function summariseWentOut(
  projectId: string,
  viewer: ViewerFacts | null,
  pick: (wentOut: Part[]) => Part[],
): Promise<{ releases: ReleaseSummary[]; current: string | null; parts: Part[] }> {
  return summariseOut(projectId, viewer, await chooseWentOut(projectId, pick));
}

async function summariseOut(
  projectId: string,
  viewer: ViewerFacts | null,
  chosen: Chosen,
  roster?: Promise<ReleaseRoster>,
): Promise<{ releases: ReleaseSummary[]; current: string | null; parts: Part[] }> {
  const { parts, groupOf, current, required } = chosen;
  const shared = await sharedFor(
    projectId,
    parts,
    viewer,
    current,
    required,
    attemptsOfChosen(chosen),
    true,
    roster,
  );
  await fillCuts(projectId, parts, groupOf, shared.facts.cutters);
  return { releases: parts.map((p) => summaryOf(p, shared)), current, parts };
}

/** The newest `limit` releases that went out, newest first: `GET releases/shipped?limit=n`. */
export async function listShippedReleases(
  projectId: string,
  viewer: ViewerFacts | null,
  limit: number,
): Promise<ReleaseShippedResponse> {
  const { releases } = await summariseWentOut(projectId, viewer, (out) => out.slice(0, limit));
  return { releases };
}

const OWES_JUDGEMENT_WITHIN_MS = 72 * 60 * 60_000;
const OWES_JUDGEMENT_AT_MOST = 5;

export interface ShippedForJudging {
  release: ReleaseSummary;
  judgedAt: string | null;
  /** The commit this release counts each issue's verdicts on, by issue id; absent where it names none. */
  builds: ReadonlyMap<string, string>;
}

function buildsOf(release: ReleaseSummary, part: Part): Map<string, string> {
  const ids = release.contents.flatMap((g) => g.issues.map((i) => i.id));
  return new Map(
    ids.flatMap((id) => {
      const sha = buildOfIssue(part, id);
      return sha ? [[id, sha] as const] : [];
    }),
  );
}

function judgedOf(out: Part[], now: Date): Part[] {
  const since = now.getTime() - OWES_JUDGEMENT_WITHIN_MS;
  return out
    .filter((p) => p.state === 'shipped')
    .filter((p, n) => n === 0 || (p.releasedAt?.getTime() ?? 0) >= since)
    .slice(0, OWES_JUDGEMENT_AT_MOST);
}

/** The newest shipped release, and those of three days a newer ship overtook (ISS-1682). */
export async function shippedForJudging(
  projectId: string,
  now: Date = new Date(),
): Promise<ShippedForJudging[]> {
  const held = await heldChoice(projectId, 'judged');
  const { releases, parts } = held
    ? await summariseOut(projectId, null, held.chosen, held.roster)
    : await summariseWentOut(projectId, null, (out) => judgedOf(out, now));
  const judged = await rosterJudgedAt(
    projectId,
    releases.map((r) => r.version),
  );
  return releases.map((release, i) => ({
    release,
    judgedAt: judged.get(release.version) ?? null,
    builds: buildsOf(release, parts[i] as Part),
  }));
}

/**
 * The newest release on production and the newest on testing, with what production is: what a
 * person's home names as live, read without the whole list (ISS-1070).
 */
export async function latestLiveReleases(
  projectId: string,
): Promise<Pick<ReleaseListResponse, 'releases' | 'production'>> {
  const { releases, current } = await summariseWentOut(projectId, null, (out) =>
    [out.find((p) => p.state === 'shipped'), out.find((p) => p.state === 'landed')].filter(
      (p): p is Part => p !== undefined,
    ),
  );
  return { releases, production: await productionOf(projectId, current) };
}

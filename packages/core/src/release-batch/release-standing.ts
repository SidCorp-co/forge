// The one door on a release's standing (ISS-1770, ISS-1768, ISS-1716, ISS-1703, ISS-1318): what a
// release waits on was read from its facts alone, so a landed release that production already serves,
// or a later shipped release carries, kept asking its master to review and promote it, and a master's
// reasoned wait on its act was written where the release never reads. The act is one call on the
// release, by its version, that records one of four things beside the run (`metadata.standing`):
//
//   supersede  a later shipped release carries it: a landed release older than the shipped line;
//   live       production already serves its work (the agent's confirmation, as the record of a
//              release is: owner rule `release-is-the-agents-record`);
//   hold       the master's reasoned wait on the act it names now, until a date or while a condition
//              stands, read by `release-view.ts:turnOf` as a decision on an item is;
//   lift       ends a hold.
//
// Nothing is derived and nothing is written silently: a body that is none of these, a release that does
// not read `landed` (for supersede and live), a superseding release that is not later or not shipped,
// and a hold on a release that waits on nobody are each refused by name, and nothing is written.

import type { ReleaseState } from '@forge/contracts/releases';
import { say, sayEn } from '@forge/contracts/said';
import type { WaitingOn } from '@forge/contracts/standing';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { pipelineRuns } from '../db/schema.js';
import { innermostAct, waitNamesMaster } from '../lib/master-wait.js';
import { releaseRunsByVersion, writeRunMetadata } from '../pipeline/index.js';
import {
  criteriaOwedSentence,
  draftOwesCriteria,
  issuesWithoutCriteria,
  noCriteriaWay,
} from './record-no-criteria.js';
import { recordPerformedRelease } from './recorded.js';
import { refuseRelease } from './refuse.js';
import { listReleases } from './release-list-read.js';
import { compareReleaseVersions, parseReleaseVersion } from './version.js';
import { givenVersionOrRefuse } from './version-store.js';

const WHY_MAX = 1_000;

/** What the master may settle a landed release as: it is carried, or production already serves it. */
export type SettledStanding =
  | { kind: 'superseded'; by: string; why: string; actor: string; at: string }
  | { kind: 'live'; why: string; evidence: string; actor: string; at: string };

/** The master's reasoned wait on one act of a release, bounded by a date or a condition. */
export interface HeldStanding {
  /** The said key of the act the release waited on when the hold was recorded: the hold covers that act only. */
  act: string;
  why: string;
  until: string | null;
  condition: string | null;
  actor: string;
  at: string;
}

/**
 * The owner's go to promote a landed release (ISS-1724): who gave it, the chat message it rests on,
 * and each criterion the release carried when it was given, with its standing then. Recorded once.
 */
export interface PromotedStanding {
  actor: string;
  at: string;
  cited: { message: string; thread: string; rid: string };
  carried: { issue: string; n: number; standing: string; proven: boolean }[];
}

export interface ReleaseStandingRecord {
  settled: SettledStanding | null;
  hold: HeldStanding | null;
  promoted: PromotedStanding | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const rec = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** The standing a run's metadata carries, or none: the one reader of `metadata.standing`. */
export function readReleaseStanding(metadata: unknown): ReleaseStandingRecord {
  const raw = rec(rec(metadata)?.standing);
  const s = rec(raw?.settled);
  const h = rec(raw?.hold);
  const actor = str(s?.actor);
  const at = str(s?.at);
  const why = str(s?.why);
  let settled: SettledStanding | null = null;
  if (actor && at && why && s?.kind === 'superseded' && str(s.by)) {
    settled = { kind: 'superseded', by: s.by as string, why, actor, at };
  } else if (actor && at && why && s?.kind === 'live') {
    settled = { kind: 'live', why, evidence: str(s.evidence) ?? '', actor, at };
  }
  const hAct = str(h?.act);
  const hWhy = str(h?.why);
  const hActor = str(h?.actor);
  const hAt = str(h?.at);
  const hold =
    h && hAct && hWhy && hActor && hAt
      ? {
          act: hAct,
          why: hWhy,
          until: str(h.until),
          condition: str(h.condition),
          actor: hActor,
          at: hAt,
        }
      : null;
  const pr = rec(raw?.promoted);
  const cited = rec(pr?.cited);
  const carried = Array.isArray(pr?.carried) ? pr.carried : null;
  const promoted =
    pr && str(pr.actor) && str(pr.at) && cited && str(cited.message) && carried
      ? ({
          actor: pr.actor,
          at: pr.at,
          cited: {
            message: cited.message,
            thread: str(cited.thread) ?? '',
            rid: str(cited.rid) ?? '',
          },
          carried,
        } as PromotedStanding)
      : null;
  return { settled, hold, promoted };
}

/**
 * Whether a hold still stands at `now`: a date to come, or a condition (no clock ends one, so it
 * stands until a lift). Where it stands, the words that say until when.
 */
export function holdingAt(
  hold: HeldStanding | null,
  now: Date,
): { why: string; until: string } | null {
  if (!hold) return null;
  if (hold.until) {
    return new Date(hold.until).getTime() > now.getTime()
      ? { why: hold.why, until: `until ${hold.until.slice(0, 10)}` }
      : null;
  }
  return hold.condition ? { why: hold.why, until: `while ${hold.condition}` } : null;
}

/**
 * A turn with the master's hold read over it (ISS-1318): where it waits on the master for the very act
 * the hold was recorded on, and the hold's date has not come or its condition stands, the wait keeps its
 * act and says why it is held, so no owed line asks it again. Any other act, or a wait on someone else,
 * reads as it always has.
 */
export function heldOver<T extends { waitingOn: WaitingOn }>(
  base: T,
  hold: HeldStanding | null,
  now: Date,
): T {
  const w = base.waitingOn;
  if (!hold || !waitNamesMaster(w) || innermostAct(w.says.act).key !== hold.act) return base;
  const held = holdingAt(hold, now);
  if (!held) return base;
  const rule = say('releases.rule.heldByDecision', {
    rule: w.says.rule,
    until: held.until,
    why: held.why,
  });
  return { ...base, waitingOn: { ...w, rule: sayEn(rule), says: { ...w.says, rule } } };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;

const reason = z.string().trim().min(1).max(WHY_MAX);

export const releaseStandingBodySchema = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('supersede'),
    by: z.string().trim().min(1).max(40),
    why: reason,
  }),
  z.strictObject({
    decision: z.literal('live'),
    why: reason,
    evidence: z.string().trim().min(10).max(WHY_MAX),
  }),
  z.strictObject({
    decision: z.literal('hold'),
    why: reason,
    until: z.string().trim().regex(ISO_DATE).optional(),
    condition: z.string().trim().min(1).max(300).optional(),
  }),
  z.strictObject({ decision: z.literal('lift'), why: reason }),
]);
export type ReleaseStandingBody = z.infer<typeof releaseStandingBodySchema>;

export const STANDING_BODY_HINT =
  'the body is { decision: "supersede", by: <a later shipped version>, why } | { decision: "live", why, evidence: <what was read showing production serves it> } | { decision: "hold", why, until: <ISO 8601 date to come> | condition: <text> } (exactly one of until and condition) | { decision: "lift", why }';

const ENDED: ReadonlySet<ReleaseState> = new Set(['shipped', 'failed', 'aborted']);

export interface ReleaseStandingResult {
  version: string;
  standing: ReleaseStandingRecord;
  /** Where a draft with no run was declared live (ISS-1864): the release record it was written as, and the issues it closed. */
  recorded?: { runId: string; closed: string[]; failed: { id: string; reason: string }[] };
}

/**
 * A draft release has no cut and no run to carry a standing (ISS-1864). Declared live, it is recorded
 * as the release production already serves, on the agent's word and under the version the draft
 * wears: its roster closes into that release, so the draft stops waiting on the master. Any other
 * decision needs a run and is refused by name.
 */
async function declareDraftLive(args: {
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
  // no production environment: nothing production serves exists to declare live, and a draft recorded
  // "live" there read as running in production (ISS-2188). Refused by name, with the way: the record
  // door writes it as released, not deployed, and settles an issue an earlier release already records.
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
  // a draft has no cut and so no promotion to wait on: the record is the performed release, not a promotion's
  const done = await recordPerformedRelease({
    projectId,
    userId,
    issueIds: args.issueIds,
    version: givenVersionOrRefuse(version),
    account: `Declared live at the release standing door: ${body.why}\n\nEvidence: ${body.evidence}`,
  });
  return {
    version,
    standing: { settled: null, hold: null, promoted: null },
    recorded: { runId: done.runId, closed: done.closed, failed: done.failed },
  };
}

/** Record one decision on the release `version` of `projectId`, or refuse it by name and write nothing. */
export async function decideReleaseStanding(args: {
  projectId: string;
  version: string;
  userId: string;
  body: ReleaseStandingBody;
  now?: Date;
}): Promise<ReleaseStandingResult> {
  const { projectId, version, userId, body } = args;
  const now = args.now ?? new Date();
  const [run] = await releaseRunsByVersion(projectId, version);
  const { releases, production } = await listReleasesWithProduction(projectId);
  const release = releases.find((r) => r.version === version);
  if (!run && release?.state === 'draft') {
    return declareDraftLive({
      projectId,
      version,
      userId,
      body,
      issueIds: release.contents.flatMap((g) => g.issues.map((i) => i.id)),
      production,
    });
  }
  if (!run || !release) {
    throw refuseRelease(
      'RELEASE_STANDING_UNKNOWN',
      `No release of this project wears ${version}: name the version the release page shows.`,
      '/version',
    );
  }
  const current = readReleaseStanding(run.metadata);
  const at = now.toISOString();
  const next: ReleaseStandingRecord = { ...current };

  if (body.decision === 'supersede' || body.decision === 'live') {
    if (release.state !== 'landed') {
      throw refuseRelease(
        'RELEASE_STANDING_NOT_LANDED',
        `Release ${version} reads \`${release.state}\`, not \`landed\`: only a landed release (its work on a branch production does not deploy from) is settled as superseded or live. A shipped release is already settled, and one still open finishes by its own run.`,
        '/version',
      );
    }
    if (current.settled) {
      throw refuseRelease(
        'RELEASE_STANDING_SETTLED',
        `Release ${version} is already settled as ${current.settled.kind} by ${current.settled.actor} at ${current.settled.at}: a settlement is recorded once.`,
      );
    }
    if (body.decision === 'supersede') {
      const own = parseReleaseVersion(version);
      const later = parseReleaseVersion(body.by);
      const carrier = releases.find((r) => r.version === body.by);
      if (!later || !carrier) {
        throw refuseRelease(
          'RELEASE_SUPERSEDE_NOT_SHIPPED',
          `No release of this project wears ${JSON.stringify(body.by)}: name the later shipped release that carries ${version}'s work, as the release page shows its version.`,
          '/by',
        );
      }
      if (!own || compareReleaseVersions(later, own) <= 0) {
        throw refuseRelease(
          'RELEASE_SUPERSEDE_NOT_OLDER',
          `Release ${version} is not older than ${body.by}: only a release older than the shipped line that carries its work is superseded by it.`,
          '/by',
        );
      }
      if (carrier.state !== 'shipped') {
        throw refuseRelease(
          'RELEASE_SUPERSEDE_NOT_SHIPPED',
          `Release ${body.by} reads \`${carrier.state}\`, not \`shipped\`: a release is superseded by one production already serves.`,
          '/by',
        );
      }
      next.settled = { kind: 'superseded', by: body.by, why: body.why, actor: userId, at };
    } else {
      if (!production) {
        throw refuseRelease(
          'RELEASE_LIVE_NO_PRODUCTION',
          `This project declares no production environment, so no release of it is declared live there: declare production in the project document first.`,
        );
      }
      next.settled = { kind: 'live', why: body.why, evidence: body.evidence, actor: userId, at };
    }
  } else if (body.decision === 'hold') {
    if (ENDED.has(release.state) || current.settled || release.attentionGroup === 'done') {
      throw refuseRelease(
        'RELEASE_HOLD_NOTHING_OWED',
        `Release ${version} waits on nobody (it reads \`${release.state}\`${current.settled ? `, ${current.settled.kind}` : ''}): there is no act to hold.`,
      );
    }
    if ((body.until === undefined) === (body.condition === undefined)) {
      throw refuseRelease(
        'RELEASE_STANDING_SHAPE',
        'a hold names exactly one of `until` (an ISO 8601 date to come, such as 2026-11-01) and `condition` (what must stand true for it to hold)',
        '/until',
      );
    }
    if (body.until !== undefined) {
      const date = new Date(body.until);
      if (Number.isNaN(date.getTime()) || date.getTime() <= now.getTime()) {
        throw refuseRelease(
          'RELEASE_STANDING_SHAPE',
          `until ${JSON.stringify(body.until)} is not an ISO 8601 date to come: a hold that has already lapsed holds nothing`,
          '/until',
        );
      }
    }
    next.hold = {
      act: innermostAct(release.waitingOn.says.act).key,
      why: body.why,
      until: body.until === undefined ? null : new Date(body.until).toISOString(),
      condition: body.condition ?? null,
      actor: userId,
      at,
    };
  } else {
    if (!current.hold) {
      throw refuseRelease('RELEASE_HOLD_NONE', `Release ${version} carries no hold to lift.`);
    }
    next.hold = null;
  }

  const wrote = await writeRunMetadata(run.id, {
    merge: { standing: next },
    touch: true,
    // a settlement is written once: a second act that raced this one finds it there and is refused
    when:
      next.settled !== current.settled
        ? sql`${pipelineRuns.metadata} #> '{standing,settled}' IS NULL`
        : undefined,
  });
  if (!wrote) {
    throw refuseRelease(
      'RELEASE_STANDING_SETTLED',
      `Release ${version} was settled by another act while this one was read: read its page again.`,
    );
  }
  return { version, standing: next };
}

async function listReleasesWithProduction(projectId: string) {
  const read = await listReleases(projectId, null);
  return {
    releases: read.releases,
    production: read.production.ok && read.production.name !== null,
  };
}

/**
 * Record the owner's go to promote a landed release, once (ISS-1724): beside the run, with the chat
 * message it rests on and the criteria the release carried at that moment. The caller has read the
 * release as landed; a second go that raced this one finds the first and writes nothing.
 */
export async function recordReleasePromotion(args: {
  projectId: string;
  version: string;
  promoted: PromotedStanding;
}): Promise<boolean> {
  const [run] = await releaseRunsByVersion(args.projectId, args.version);
  if (!run) return false;
  const wrote = await writeRunMetadata(run.id, {
    merge: { standing: { ...readReleaseStanding(run.metadata), promoted: args.promoted } },
    touch: true,
    when: sql`${pipelineRuns.metadata} #> '{standing,promoted}' IS NULL`,
  });
  return Boolean(wrote);
}

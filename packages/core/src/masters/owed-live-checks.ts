// The live verdicts a project's recent shipped releases owe (ISS-1200): each issue one carries, closed
// by it, whose criteria the release reads open, judged on nothing production serves
// (`release-batch/release-view.ts:proofOf`). It is master work (`masters/owed.ts`), so an outdated
// pane owing only these is replaced rather than drained with nothing placed: drained, the box refuses
// the run declaration the live judge needs. The newest shipped release counts, and those of the last
// three days a newer ship overtook (`release-list-read.ts:shippedForJudging`); an issue leaves the
// count once its criteria are judged or moved out, so the count reaches zero.
// A check counts only where a judge can get in (FB-611): the environment judged on names a testing
// profile and no person owes an open question on the issue. Otherwise it waits on a person, said in
// the nudge as that wait, and keeps or replaces no pane. So is an issue whose every criterion still
// open was recorded `skipped` at the release build, for want of a route (ISS-1218): the skips name
// what is missing, and a judging run would only find the same. A criterion an owner's decision
// accepts on a test run at a named commit is not open (ISS-1223, REQ-36 BC-22): it owes no live verdict.

import type { ReleaseSummary } from '@forge/contracts/releases';
import { guideCall } from '../guides/index.js';
import { agrees } from '../lib/plural.js';
import {
  type JudgingEnvironmentRead,
  type LiveCheckOwed,
  type LiveCheckWait,
  type LiveCheckWaiting,
  mastersPorts,
} from './ports.js';

/**
 * Of the shipped releases, newest first, the issues each closed that still wait for their live
 * verdict, an issue counted on the newest release carrying it. Pure.
 */
export function liveChecksOf(
  releases: ReadonlyArray<{ release: ReleaseSummary; judgedAt: string | null }>,
): LiveCheckOwed[] {
  const seen = new Set<string>();
  return releases.flatMap(({ release, judgedAt }) => {
    if (release.state !== 'shipped') return [];
    return release.contents.flatMap((group) =>
      group.issues.flatMap((i) => {
        if (seen.has(i.id)) return [];
        seen.add(i.id);
        if (i.status !== 'closed' || i.proof !== 'open') return [];
        return [
          {
            version: release.version,
            issueId: i.id,
            key: i.key,
            ...(i.unreached ? { unreached: i.unreached } : {}),
            ...(judgedAt ? { judgedAt } : {}),
          },
        ];
      }),
    );
  });
}

/**
 * ISS-1200: the live verdicts a shipped release owes, which no run judges unless the master declares
 * one; then those no judge can get in to take, said as a wait on a person (FB-611).
 */
export function liveChecksLine(
  checks: readonly LiveCheckOwed[],
  waiting: readonly LiveCheckWaiting[] = [],
): string {
  return ownLiveChecksLine(checks) + liveChecksWaitingLine(waiting);
}

function ownLiveChecksLine(checks: readonly LiveCheckOwed[]): string {
  const unjudged = checks.filter((c) => !c.judgedAt);
  const after = checks.filter((c) => c.judgedAt);
  return rosterCallLine(unjudged) + judgedRosterLine(after);
}

const namedChecks = (checks: readonly LiveCheckOwed[]) => ({
  versions: [...new Set(checks.map((c) => c.version))].join(', '),
  keys: checks.map((c) => `${c.key} ${c.issueId}`).join(', '),
});

function rosterCallLine(checks: readonly LiveCheckOwed[]): string {
  if (checks.length === 0) return '';
  const { versions, keys } = namedChecks(checks);
  return ` ${checks.length} issue${agrees(checks.length, '', 's')} the shipped release ${versions} carried ${agrees(checks.length, 'owes its', 'owe their')} live verdict (${keys}): nothing has judged ${agrees(checks.length, 'its', 'their')} criteria on what production serves. A release is judged once for its whole roster (ISS-1682): declare one judging run, \`--role qa\`, per release, to judge every criterion of its roster on the build it shipped and record them all in one call, \`POST /api/projects/:id/releases/${versions.includes(',') ? ':version' : versions}/roster-judgement\` { commit: <the commit the release shipped>, verdicts: [{ issue, criterion, verdict, reason }] }, never issue by issue; or move a criterion that cannot be judged there out on the record without unearning it, through the verdict door (\`POST /api/issues/:id/verdicts\`): \`skipped\` at the release build naming what is missing, which never displaces a pass there, or a commit pass naming the owner's accepting \`decision\` in \`acceptedOn\`; \`${guideCall('qa')}\` is how.`;
}

/** What a release's one judgement left open: the door takes no second, so each goes on its issue. */
function judgedRosterLine(checks: readonly LiveCheckOwed[]): string {
  if (checks.length === 0) return '';
  const { versions, keys } = namedChecks(checks);
  return ` ${checks.length} issue${agrees(checks.length, '', 's')} of release ${versions}, already judged once for its whole roster, still ${agrees(checks.length, 'owes', 'owe')} a live verdict (${keys}): a second roster call is refused, so record each on its issue with \`POST /api/issues/:id/verdicts\` at the release's build.`;
}

/**
 * The checks a judge can get in to take, and those waiting on a person with why: the environment
 * judged on names no testing profile, or a person owes an open question on the issue. Pure.
 */
export function liveChecksReach(
  checks: readonly LiveCheckOwed[],
  judging: JudgingEnvironmentRead | null,
  questioned: ReadonlySet<string>,
): { liveChecks: LiveCheckOwed[]; liveChecksWaiting: LiveCheckWaiting[] } {
  const liveChecks: LiveCheckOwed[] = [];
  const liveChecksWaiting: LiveCheckWaiting[] = [];
  for (const check of checks) {
    // a criterion no judge has a route to is skipped naming what is missing (`guides/qa.md`): a
    // judging run would find the same, so it waits on whoever adds the route (ISS-1218)
    const waits: LiveCheckWait | null = check.unreached
      ? { kind: 'skipped', missing: check.unreached }
      : !judging?.testing
        ? { kind: 'no_testing_profile', environment: judging?.name ?? null }
        : questioned.has(check.issueId)
          ? { kind: 'question' }
          : null;
    if (waits) liveChecksWaiting.push({ ...check, waits });
    else liveChecks.push(check);
  }
  return { liveChecks, liveChecksWaiting };
}

/** The live checks the latest shipped release owes, split by whether a judge can get in to take them. */
export async function readLiveChecks(
  projectId: string,
): Promise<{ liveChecks: LiveCheckOwed[]; liveChecksWaiting: LiveCheckWaiting[] }> {
  const { checks, judging, questioned } = await mastersPorts().liveChecksOwed(projectId);
  return liveChecksReach(checks, judging, new Set(questioned));
}

/** A skip's reason, cut to a line: the issue holds it whole. */
const shortReason = (r: string) => (r.length > 160 ? `${r.slice(0, 157)}...` : r);

const waitWhy = (w: LiveCheckWait): string =>
  w.kind === 'question'
    ? 'a person owes an open question on it'
    : w.kind === 'skipped'
      ? `every criterion still open is recorded skipped at the release build, for want of: ${[...new Set(w.missing.map(shortReason))].join('; ')}`
      : w.environment
        ? `\`${w.environment}\` names no testing profile, so no judge can sign in there`
        : 'the project names no environment to judge on';

/** FB-611: a live check no judge can get in to take is a wait on a person, said, never asked of the master. */
function liveChecksWaitingLine(waiting: readonly LiveCheckWaiting[]): string {
  if (waiting.length === 0) return '';
  const items = waiting.map((c) => `${c.key} ${c.issueId} on ${c.version}: ${waitWhy(c.waits)}`);
  return ` ${waiting.length} live verdict${agrees(waiting.length, '', 's')} a shipped release owes ${agrees(waiting.length, 'waits', 'wait')} on a person, not on you (${items.join('; ')}). Nothing here is yours to run until a person adds what each names or answers the question.`;
}

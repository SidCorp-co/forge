// What waits at the release gate on the master's own record (ISS-774, ISS-888, ISS-961): the drafts
// filed for an owed merge, every release hold whose act is the agent's, and every ended release run
// still claiming gate issues, each named with its command; and what a release waits on the master
// for: every act its standing names it for (ISS-1058, ISS-1278), its approval request, its merges
// and its name.

import type { ReleaseEndedRunHold } from '@forge/contracts/releases';
import { guideCall } from '../guides/index.js';
import { agrees } from '../lib/plural.js';
import { WATCHED } from './admissible-line.js';
import { watchWords } from './hold-watch.js';
import { holdEnds } from './owed-held.js';
import {
  type FilingRecordOwed,
  mastersPorts,
  type ReleaseActOwed,
  type ReleaseHoldOwed,
  type ReleaseMergeOwed,
} from './ports.js';

/** A line names the guide that holds its method by slug, never restates it (REQ-23 BC-2). */
const method = (slug: Parameters<typeof guideCall>[0]) => `\`${guideCall(slug)}\``;

/**
 * ISS-774: a draft filed for an owed merge and marked at it closes only on a shipped release whose
 * commit holds the merge; no cut claims a draft. Named while it waits for one, and with the record to
 * make once one has shipped.
 */
export function recordingsLine(recordings: FilingRecordOwed[]): string {
  const ready = recordings.filter((r) => r.release !== null);
  const waiting = recordings.filter((r) => r.release === null);
  let line = '';
  if (ready.length > 0) {
    const keys = ready.map(
      (r) => `${r.key} ${r.issueId}: !${r.number} at ${r.commit}, ${r.release}`,
    );
    line += ` ${ready.length} draft${agrees(ready.length, '', 's')} filed for an owed merge and marked at it ${agrees(ready.length, 'waits', 'wait')} on ${agrees(ready.length, 'its', 'their')} record on a release that shipped the merge, and a release cut after it landed has shipped (${keys.join('; ')}): record each on that release (\`forge-runner api projects/<projectId>/shipped-in-records -X POST -d '{"issueId":"<id>","version":"<version>","evidence":"<git>"}'\`), which checks the release's commit contains the merge and closes the draft there; where it does not, name the shipped release whose commit does, as ${method('issue-flow')} (Land, mark, move) says.`;
  }
  if (waiting.length > 0) {
    const keys = waiting.map((r) => `${r.key} ${r.issueId}: !${r.number} at ${r.commit}`);
    line += ` ${waiting.length} draft${agrees(waiting.length, '', 's')} filed for an owed merge ${agrees(waiting.length, 'is', 'are')} marked, awaiting a release that contains the merge (${keys.join('; ')}): no cut claims a draft, so nothing is owed until one ships; this line then names the record to make.`;
  }
  return line;
}

/** The hold whose act is a shipped-in record (`release-batch/shipped-in.ts`). */
const SHIPPED_IN_OWED = 'RELEASE_SHIPPED_IN_OWED';

/**
 * ISS-888: a release hold names an act, and the one it names for the agent is the master's to take,
 * so every such hold is said here with its command; a hold written and never read is the defect.
 * The ended runs still claiming gate issues are said first, each once with its own act (ISS-961).
 */
export function releaseHoldsLine(
  holds: ReleaseHoldOwed[],
  ended: ReleaseEndedRunHold[] = [],
  held: readonly ReleaseHoldOwed[] = [],
): string {
  if (holds.length === 0) return endedRunHoldsLine(ended) + heldGateLine(held);
  const named = (list: ReleaseHoldOwed[]) =>
    list.map((h) => `${h.key} ${h.issueId}: ${h.code}, waiting for ${h.waitingFor}`).join('; ');
  const shippedIn = holds.filter((h) => h.code === SHIPPED_IN_OWED);
  const other = holds.filter((h) => h.code !== SHIPPED_IN_OWED);
  let line = '';
  if (shippedIn.length > 0) {
    line += ` ${shippedIn.length} issue${agrees(shippedIn.length, ' waits', 's wait')} at the release gate on the record of the release that shipped ${agrees(shippedIn.length, 'it', 'them')}, which you owe (${named(shippedIn)}): read each hold (\`forge-runner api issues/<id>\`, its \`releaseHold\` names the releases and the landing), check with git which shipped release contains the landing, and record it (\`forge-runner api projects/<projectId>/shipped-in-records -X POST -d '{"issueId":"<id>","version":"<the shipped release holding it>","evidence":"<the git command and its answer>"}'\`), which closes the issue into it; send \`"version":null\` where none holds it, and the next release takes it.`;
  }
  if (other.length > 0) {
    line += ` ${other.length} issue${agrees(other.length, ' waits', 's wait')} at the release gate on a hold whose act is yours (${named(other)}): read each hold (\`forge-runner api issues/<id>\`, its \`releaseHold.reason\` names the act and its door) and take that act${outOfGate(other)}; where the act waits on someone else, record why as a decision on the issue (\`forge-runner api issues/<id>/events -X POST\`) with a date to come or a condition naming what it waits on, and the row reads as held here until then.`;
  }
  return endedRunHoldsLine(ended) + line + heldGateLine(held);
}

/** The way off the gate a line offers: a move for an open issue, never for a closed one (FB-1424). */
function outOfGate(list: readonly ReleaseHoldOwed[]): string {
  const closed = list.filter((h) => h.closed).map((h) => h.key);
  const move =
    closed.length === list.length
      ? ''
      : ', or move the issue out of `awaiting_release` if it is not to ship, saying why';
  if (closed.length === 0) return move;
  return `${move}; ${closed.join(', ')} ${agrees(closed.length, 'is', 'are')} closed, so no move takes ${agrees(closed.length, 'it', 'them')} off the gate: one that changed no code leaves by a shipped-in record with \`"version":null\` and its reason (\`forge-runner api projects/<projectId>/shipped-in-records -X POST\`)`;
}

function heldGateLine(held: readonly ReleaseHoldOwed[]): string {
  if (held.length === 0) return '';
  const named = held.map((h) => {
    const hold = h.hold;
    const words = hold ? [holdEnds(hold), watchWords(hold)].filter(Boolean).join(', ') : '';
    return `${h.key} ${h.issueId}: ${h.code}, ${words}`;
  });
  return ` ${held.length} issue${agrees(held.length, ' waits', 's wait')} at the release gate held by your own decision, so no act is owed on ${agrees(held.length, 'it', 'them')} now (${named.join('; ')}); ${agrees(held.length, 'it is', 'they are')} named here as owed again once the date passes or the decision is settled or withdrawn. ${WATCHED}`;
}

/**
 * ISS-961: a release run that ended still claiming gate issues keeps them out of every roster, and a
 * cut is refused until no ended run does. The abort it owes is the master's act; a claim the sweep
 * lets go of within a minute is named too, so the master is not left reading a refusal it cannot place.
 */
function endedRunHoldsLine(holds: ReleaseEndedRunHold[]): string {
  if (holds.length === 0) return '';
  const owed = holds.filter((h) => h.act === 'abort');
  const passing = holds.filter((h) => h.act === 'sweep');
  let line = '';
  if (owed.length > 0) {
    line += ` ${owed.length} release run${agrees(owed.length, ' that ended still claims', 's that ended still claim')} issues at the release gate and ${agrees(owed.length, 'owes its', 'owe their')} abort, which you owe; no cut is taken until then: ${owed.map((h) => h.sentence).join(' ')}`;
  }
  if (passing.length > 0) {
    line += ` ${passing.map((h) => h.sentence).join(' ')}`;
  }
  return line;
}

/** One digest line per held issue, so the master's work moves when a run's act or its issues do. */
export function endedRunHoldsWork(holds: ReleaseEndedRunHold[]): string[] {
  return holds.flatMap((h) =>
    h.issues.map((i) => `ended-run-hold:${h.runId}|${h.act}|${i.issueId}`),
  );
}

/**
 * ISS-1058, ISS-1278: every act a release's standing names the master for — a cut, a landing to
 * record, a promotion change request to open, a return to answer, a gate's act on its issues — is
 * yours whether or not a master stood when it fell due.
 */
function releaseActsLine(acts: readonly ReleaseActOwed[]): string {
  if (acts.length === 0) return '';
  const named = acts.map((a) => `${a.version}: ${a.act}`).join('; ');
  return ` ${acts.length} release${agrees(acts.length, ' waits', 's wait')} on an act that is yours (${named}): read each release's page (\`forge-runner api projects/<projectId>/releases/<version>\`, its \`waitingOn\` and gates name the act and its door) and take it; a release whose changes cannot be undone names a person instead, and is not on this line. A release a later shipped release carries, or that production already serves, is settled at its own door, \`forge-runner api projects/<projectId>/releases/<version>/standing -X POST\` with \`{"decision":"supersede","by":"<later shipped version>","why":"…"}\` or \`{"decision":"live","why":"…","evidence":"<what you read>"}\` (a draft takes no \`supersede\`; on a draft, \`live\` is not an acknowledgement: it records the performed release under the version the draft wears and closes every issue of its roster; the answer names each issue and its version, and a roster issue whose work an earlier release carried goes in \`carried\`; to acknowledge a reminder, hold it); an act you keep waiting is recorded at the same door as \`{"decision":"hold","why":"…","until":"<ISO date>"}\` or \`"condition":"…"\` (\`{"decision":"lift","why":"…"}\` ends it), and a release so held is off this line until the date passes or the condition is lifted; a condition naming what it waits on in a form Forge reads (\`merge request <number> merged\`, \`branch <name> moves from <commit>\`, \`question <id> answered\`, \`case <id> due\`, \`variable <KEY> set\` (or \`set in <environment>\`), \`secret <scope>/<name> stored\`, or another release's version) lapses when that happens, and the release comes back to this line once. ${method('issue-flow')} (Land, mark, move) is how.`;
}

type ReleaseApprovalAsk = {
  runId: string;
  version: string | null;
  namesNoEnvironment?: boolean;
};

const releaseName = (r: { runId: string; version: string | null }) =>
  r.version ? `${r.version} (run ${r.runId})` : `run ${r.runId}`;

/** The acts a running release owes the master: its approval request, then its merges in order. */
export function releasesLine(
  acts: readonly ReleaseActOwed[],
  releaseApprovals: readonly ReleaseApprovalAsk[],
  releaseMerges: readonly ReleaseMergeOwed[],
): string {
  let line = releaseActsLine(acts);
  if (releaseApprovals.length > 0) {
    const none = releaseApprovals[0]?.namesNoEnvironment === true;
    const environment = none
      ? ''
      : '"environment":"<the environment before production the reading was taken on>",';
    const why = none
      ? " This project's evidence names no environment: the approval rests on the commit and the reading."
      : '';
    line += ` ${releaseApprovals.length} running release${agrees(releaseApprovals.length, ' waits', 's wait')} for an approval request, which this project requires before any production act (${releaseApprovals.map(releaseName).join(', ')}): ask for each with \`forge-runner api projects/<projectId>/release-batches/<runId>/approvals -X POST -d '{"evidence":{${environment}"commit":"<the full sha read>","reading":"<what was read there, at most 500 characters>"}}'\`, and someone holding releases.approve accepts or returns it.${why}`;
  }
  if (releaseMerges.length > 0) {
    const steps = releaseMerges.map(
      (m) =>
        `${releaseName(m)}: ${m.next.label} next, ${m.merged} of ${m.total} merged, through ${m.next.issueKey} ${m.next.issueId}`,
    );
    line += ` ${releaseMerges.length} accepted release${agrees(releaseMerges.length, ' waits', 's wait')} for you to merge its requests in their declared order (${steps.join('; ')}): merge each next one with \`forge-runner api issues/<issueId>/merge-pull-request -X POST -d '{"pullRequest":<number>}'\`, one at a time; the release ends at its last merge, and where its owner deploys nothing is deployed for it. A refusal names its fault: \`RELEASE_MERGE_HEAD_MOVED\` means the request's head is not the one the owner accepted, so abort the release and cut it again on the new head, or have the new head approved.`;
  }
  return line;
}

/**
 * The unnamed releases the master is asked to name: none where naming goes to somebody else (ISS-590).
 * Naming takes project.admin, which a master acting as a member is refused, so asking it would ask
 * every pass for a write it can never make; the release's page names its admins instead.
 */
export async function releasesTheMasterNames(projectId: string): Promise<{ version: string }[]> {
  const ports = mastersPorts();
  const unnamed = await ports.releasesUnnamed(projectId);
  if (unnamed.length === 0) return unnamed;
  return (await ports.releaseNamer(projectId)).to === 'master' ? unnamed : [];
}

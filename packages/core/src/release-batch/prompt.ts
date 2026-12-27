// ISS-764 — prompt assembly for the release_batch job.
// Untrusted issue text is wrapped via markUntrusted (same as every state prompt).

import { JOB_ACT_HEADER } from '@forge/contracts/jobs';
import { OWNER_ASK_LIST } from '../guides/index.js';
import { runtimeLogHint } from '../integrations/deploy/index.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { describeCrossings, type ReleasePath } from '../project-config/index.js';
import { FINISH_ACCOUNT_KEY } from './finish-body.js';
import { RELEASE_BATCH_SKILL, type ReleasePlan, releaseBatchPath } from './plan.js';

interface IssueSummary {
  id: string;
  displayId: string;
  title: string;
  /** The commit the issue's mark names (`issues/mark-trail.ts:markedCommitsOf`), or null where none. */
  markedCommit: string | null;
}

/** The cleanup run whose landings a release carries, and the head its report left (ISS-2334). */
export interface CleanupCarried {
  run: string;
  branch: string;
  head: string;
}

interface BuildReleaseBatchPromptArgs {
  runId: string;
  projectId: string;
  /** `null` on a project with no git source, which is a fact about the project and not a refusal. */
  defaultBranch: string | null;
  path: ReleasePath;
  issues: IssueSummary[];
  plan: ReleasePlan;
  /** False where no box eligible to release carries the declared label. */
  releaseRunnerPreferenceMet: boolean;
  /** The line a red last runner release run is said in (`runner-autorelease.ts`); empty where none is owed. */
  runnerAutorelease?: string;
  cleanup?: CleanupCarried | null;
}

/**
 * What the run is told about the commits its roster landed at (ISS-955): each issue's marked commit
 * on its roster line, and that the head it cuts must hold every one. The release is the agent's
 * record (owner 2026-11-01), so Forge compares nothing at finish; the run is given what to check.
 */
function rosterLine(i: IssueSummary): string {
  const title = markUntrusted(i.title, { source: 'issue.title' });
  const at = i.markedCommit ? `marked at \`${i.markedCommit}\`` : 'no commit marked';
  return `- ${i.displayId} (${at}) — ${title}`;
}

function renderMarkedCommits(issues: readonly IssueSummary[]): string {
  if (!issues.some((i) => i.markedCommit)) return '';
  return `
Each issue above names the commit its mark claims. Cut this release from a head that holds every one: \`git merge-base --is-ancestor <commit> <head>\` exits 0 for each. An issue whose commit the head does not hold is not in this release — cut from a newer head that holds it, or abort naming that issue. Forge compares nothing at \`finish\`: this check is yours, and the release you record claims every issue on its roster.
`;
}

/** What the run is told of the cleanup landings its release carries (REQ-158). */
function renderCleanup(c: CleanupCarried | null | undefined): string {
  if (!c) return '';
  return `
### Cleanup landings in this batch
This release carries the landings of cleanup run \`${c.run}\`, whose report left \`${c.head}\` on \`${c.branch}\`. Cut it from a head that holds that commit: \`git merge-base --is-ancestor ${c.head} <head>\` exits 0. Report its range as every release does; the release page lists the cleanup landings from it, past the commit the release before this one shipped. Name what users see change in your account on \`finish\`.
`;
}

/** One deploy channel; on a production of several sites, the site it deploys, its origin and probe (ISS-1077). */
function channelLine(
  c: ReleasePlan['channels'][number],
  _i: number,
  all: readonly unknown[],
): string {
  const base = `- ${c.provider}${c.label ? ` [${c.label}]` : ''}, binding ${c.bindingId}`;
  if (all.length < 2) return base;
  const url = c.url ? `, ${c.url}` : '';
  const probe = c.verify ? `, verified by ${c.verify.probes.map((p) => p.url).join(', ')}` : '';
  return `${base}: site \`${c.site}\`${url}${probe}`;
}

/** What a finish over several production sites sends, and what it is refused without (ISS-1077). */
function renderSites(plan: ReleasePlan): string {
  const all = [...plan.channels.map((c) => c.site), ...plan.externalSites.map((s) => s.site)];
  if (all.length < 2) return '';
  const names = all.map((n) => `\`${n}\``).join(', ');
  // ISS-1139: a site deployed outside Forge is deployed by its own door, and only recorded here
  const outside =
    plan.externalSites.length === 0
      ? ''
      : ` ${plan.externalSites.map((s) => `\`${s.site}\``).join(', ')} ${plan.externalSites.length === 1 ? 'is' : 'are'} deployed outside Forge: no binding here deploys ${plan.externalSites.length === 1 ? 'it' : 'them'}. Have the door that deploys ${plan.externalSites.length === 1 ? 'it' : 'each'} (forge-ops, a CI pipeline) deploy this release, then read what ${plan.externalSites.length === 1 ? 'it serves' : 'each serves'} through ${plan.externalSites.length === 1 ? 'its' : 'its own'} runtime verification and name it in \`sites\` like any other.`;
  return `\n\n### Every production site
Production is ${all.length} sites: ${names}. Deploy each bound one through its own binding (each parks on its own confirm where it deploys on request), and judge each by its own runtime verification.${outside} \`finish\` names every one in \`sites\`, each with the version or commit its verification read it serving: \`{"sites":[{"name":"<site>","serves":"<version or commit>"}]}\`. A finish that leaves a site out, or names one still waiting on its confirm, is refused \`RELEASE_SITE_NOT_SHIPPED\` naming it: the release holds as not shipped until every site is, or until you abort.`;
}

export function buildReleaseBatchPrompt(args: BuildReleaseBatchPromptArgs): string {
  const { runId, projectId, defaultBranch, path, issues, plan } = args;
  const roster = issues.map(rosterLine).join('\n');
  const baseLine = defaultBranch ? `\ndefaultBranch: ${defaultBranch}` : '';
  const production = path.production
    ? `\nproduction: environment \`${path.production.name}\`${path.production.declaration.deploysFrom ? `, deploys from \`${path.production.declaration.deploysFrom}\`` : ''}`
    : '';
  // What was true when the batch was CUT, never where it ended up running: the
  // job is claimed after this string is built, and a box carrying the label can
  // come online in between. The box that took it is in the batch context.
  const runnerLine = plan.releaseRunnerLabel
    ? `\nrelease runner: this project prefers a box labelled \`${plan.releaseRunnerLabel}\`${
        args.releaseRunnerPreferenceMet
          ? ''
          : ` — no box eligible to release carried it when this batch was cut. Read \`releaseRunner\` in the batch context for the box this job was claimed on, and say whether the preference was honoured in your account, \`${FINISH_ACCOUNT_KEY}\` on \`finish\`.`
      }`
    : '';
  const channelLines =
    plan.channels.length === 0
      ? 'deploy channel: none declared to Forge'
      : `deploy channel:\n${plan.channels.map(channelLine).join('\n')}`;

  return `## Batch Release

projectId: ${projectId}
runId: ${runId}
promotions: ${describeCrossings(path)}${baseLine}${production}${runnerLine}
${channelLines}

### Issues in this batch (${issues.length})
${roster}
${renderMarkedCommits(issues)}${renderCleanup(args.cleanup)}${args.runnerAutorelease ? `\n${args.runnerAutorelease}\n` : ''}${renderReach(projectId, runId)}${ATTEMPT_IDENTITY}${renderMethod()}${renderProcedure(plan, projectId)}
Start by reading the batch context: \`forge-runner api ${releaseBatchPath(projectId, runId)}\`.
`;
}

/**
 * Every call this job makes to Forge goes through one REST path, on the credential its pane was
 * opened with. A run that cannot reach it cannot record a release, so it is told to stop before the
 * release rather than discover that at `finish` (ISS-1211).
 */
function renderReach(projectId: string, runId: string): string {
  const path = releaseBatchPath(projectId, runId);
  return `
### How you reach Forge
Every call below is \`forge-runner api ${path}[/...]\`: \`${path}\` reads the batch, \`${path}/method -X POST\` announces your method, \`${path}/finish -X POST\` records the release and takes your account of it in \`${FINISH_ACCOUNT_KEY}\`, which the release page shows, \`${path}/state\` reads its outcome, \`${path}/abort -X POST\` gives the batch back. It runs on the credential this session was started with. Right after you push the release commit, before you deploy it, \`forge-runner release range --project-id ${projectId} --run ${runId} --head <sha>\`, run in the checkout you cut the release in, reports what its commit range ships on the same credential: the release page reads what an admin must do from it, and Forge tags that commit \`v<version>\` on the source host, so the build you deploy can read its version.

Right before every push, tag and deploy, read \`${path}/state\` and your own job, \`forge-runner api jobs/<the job id the dispatch header names>\`. Where \`runStatus\` reads \`completed\`, \`failed\` or \`cancelled\`, or your job’s \`status\` reads \`cancelled\` or its \`cancellationRequested\` is true, this run is no longer yours: it was cancelled. STOP there: push, tag and deploy nothing more, call no \`finish\` or \`abort\`, and end the turn saying what you read. A job read \`failed\` alone is not that: a box that lost sight of its pane marks a job failed while its session still runs, so go on.

If the first call is refused, STOP before you touch any branch, tag or deployment: nothing you did could be recorded. End the turn saying so, with the refusal's text. Do not look for another credential on this machine.

A deploy that answers \`pendingHumanConfirm\` waits on a person's confirm, named in its \`waitsOn\`; they are told in Needs you, and this run stays open for them. Hold it: never abort a release for that wait. Once they confirm, the deploy goes out on this run and you carry it on to \`finish\`.

A production act, the deploy door's \`POST /api/projects/:id/integrations/coolify/deploy\` included, is refused \`RELEASE_APPROVAL_REQUIRED\` when no admin approval is asked for this run (ask with \`${path}/approvals\`; an admin gives it) and \`RELEASE_AWAITING_APPROVAL\` while the one you asked waits; a deploy naming no run (only an integrationId) is refused the same where approval is required, so always deploy with this run's \`pipelineRunId\`. A production act refused \`RELEASE_AWAITING_APPROVAL\` waits on the approval this run asked for: the run is parked on it, holding its version and roster, and Forge refuses its abort by an agent. End your turn there. The decision reaches this run, in this session or as a new release job on it: an approval carries the release on under the same version; a return names why, and then you answer it and ask again, or abort with that reason.
`;
}

/**
 * What a refusal naming this attempt means (ISS-1410): the box names the job on every call from its
 * pane, and core refuses a release act from an attempt that no longer holds the run, by name.
 */
const ATTEMPT_IDENTITY = `
Every call from this pane names your job (\`${JOB_ACT_HEADER}\`, from \`$FORGE_JOB\`). Forge refuses \`method\`, the range report, \`carried\`, a deploy, \`finish\` and \`abort\` from an attempt that no longer holds this run: \`RELEASE_ATTEMPT_SUPERSEDED\` names the later attempt that holds it, \`RELEASE_ATTEMPT_ENDED\` says this attempt was cancelled. Either one means this run is not yours: push, tag and deploy nothing more, and end the turn saying what was refused.
`;

/**
 * The line that points at the method, off the SAME constant the job's `skillName` carries.
 *
 * `skillName` named `release-flow` and nothing invoked it: the runner reads no such column, and this
 * prompt never mentioned it, so the field selected nothing while reading like a designation
 * (ISS-1042). The name reaching the agent is what makes it true. It points; it no longer gates
 * (ISS-1276) — the procedure above is the method, and this is a way of loading one shape of it.
 */
function renderMethod(): string {
  return `
### Your method
Load it if this session has it: run the \`${RELEASE_BATCH_SKILL}\` skill, then announce what you loaded with \`method\` (\`{"skill":"<name>","loaded":true}\`).

If it will not load, announce THAT — \`loaded: false\` with a detail saying why — and carry on under the release procedure below, which is this project's own method. \`finish\` does not read the announcement and does not refuse a run that made none. What does depend on it: a deploy (\`POST /api/projects/:id/integrations/coolify/deploy\`) is refused until this run has recorded SOMETHING on its release batch, because until then nothing shows the credential this session holds can record what the deploy did.
`;
}

/**
 * The project's own release ritual, verbatim. Operator-authored text, so it is
 * NOT wrapped as untrusted: an operator writing their release steps is giving
 * an instruction, which is the opposite of an issue title arriving from a
 * stranger.
 *
 * ISS-1276 — where the project declares none, Forge says so and names where the method is instead.
 * It composed one until then, out of a registry of per-provider deploy steps exactly one provider
 * ever declared, refused the release for every provider that declared none, and threw the whole
 * composition away for every project that HAD declared a procedure.
 */
function renderProcedure(plan: ReleasePlan, projectId: string): string {
  const blocks: string[] = [
    plan.procedure
      ? `### This project's release procedure\n${plan.procedure}`
      : UNDECLARED_PROCEDURE,
  ];
  for (const channel of plan.channels) {
    if (!channel.instructions) continue;
    const named = channel.label ? `${channel.provider} [${channel.label}]` : channel.provider;
    blocks.push(`### Deploy channel notes (${named})\n${channel.instructions}`);
  }
  if (plan.channels.length > 0) blocks.push(`${RECORD_CLOSES}${renderSites(plan)}`);
  blocks.push(renderRepairForward(plan, projectId));
  return `\n${blocks.join('\n\n')}\n`;
}

const RECORD_CLOSES = `### Your finish is the release's record
Call \`finish\` once you have watched the deploy go live: your finish is the record of this release under the version it was cut with, and it closes the roster (owner ruling 2026-11-01). The server reads no probe, no deployment record and no provider report, and replays no kept probe. Pass \`commit\`, the SHA you pushed, as your evidence: it is kept, never compared. Pass \`${FINISH_ACCOUNT_KEY}\`, your account of the release (the tag, what you read, what you did), which the release page shows; comments on the roster's issues are not where it goes. Read the outcome with \`state\`: \`finish.verification\` reads \`recorded\`. Never call \`finish\` for a deploy you did not see land.`;

const UNDECLARED_PROCEDURE = `### This project's release procedure
This project has declared none to Forge.
Forge writes no release steps of its own, for this project or for any other.
The method is where this project keeps it. Read it there:
- the repository you are releasing — its release and deploy scripts, its CI workflows, its branch and changelog conventions;
- the project's own configuration, which the batch context above carries;
- what this session already knows about this project.
Say which of those you read and what you took from each in your account, \`${FINISH_ACCOUNT_KEY}\` on \`finish\`.`;

function renderRepairForward(plan: ReleasePlan, projectId: string): string {
  return `### If the deploy comes up dead
${runtimeLogHint(plan.channels, projectId)}REPAIR FORWARD. You may push a fix and deploy again. You may NOT \`git revert\`, \`reset --hard\` or force-push a shared branch, and you may NOT restore an earlier build — not by hand, not through Coolify, not by redeploying an older tag. From inside this session you cannot tell an outage you caused from one that was already there, and undoing reviewed work does not end an outage that survives it. A deploy that breaks health, smoke or Sentry within about ten minutes opens an urgent hotfix issue by itself (it goes first in the queue), so the repair is filed even where you cannot make it here. Before shipping, read only for harm that cannot be undone (\`POST /api/projects/:projectId/releases/harm-check\` with the changed files: a leaked secret, a movement of money, destroyed data; a destructive migration is run first against a copy). Do NOT judge the roster from this session: \`POST /api/projects/:projectId/releases/:version/roster-judgement\` is refused \`ROSTER_RELEASE_NOT_SHIPPED\` until your \`finish\` has stamped the release shipped, and \`finish\` ends this session. Put what you read on the served build in your finish account; the live judge judges the whole roster once at the commit you finished with, after the finish. A criterion that needs live traffic becomes a watch (\`POST /api/issues/:id/watches\`), never a hold. A red CI check unrelated to the build and the deploy's health holds nothing: it is recorded as cleanup debt.

Where you cannot repair forward inside this run: \`abort\` with the reason, and comment on each issue with what failed and what state production is in. The abort closes nothing, and its answer says where each issue now is.

When what stopped you is a person's to fix (a credential this box lacks, an access grant, a decision only a person owns: ${OWNER_ASK_LIST}), add \`"blocker":{"owes":"human","waitingFor":"<what they must do>"}\` to the abort: the roster stays at the gate held for that person, and no automatic release cuts it again until they act. When nothing is left to release because an earlier release already shipped (finished, production verified serving it) the roster's work, add \`"shippedIn":{"version":"<that release>","evidence":"<the git command and its answer>"}\` instead: each issue is recorded as shipped there and closes, and one that cannot waits on its agent's shipped-in record, never on a person. A release whose run ended aborted never shipped, so it is no \`shippedIn\` (\`RELEASE_SHIPPED_IN_UNKNOWN\`): where the code is deployed under one, abort with \`"promotedRoster":"return-to-gate"\` and \`carried\`, then write the release record, \`POST /api/projects/:projectId/release-records\` with \`issueIds\`, \`version\` and \`account\`, which closes the roster. Say what now carries this release's version outside Forge: \`"carried":[{"kind":"tag","name":"<the tag>"}]\`, one entry per pushed tag, release commit (\`commit\`), published artifact (\`artifact\`) or notice sent to people (\`notice\`), or \`"carried":[]\` when nothing of this release left the box. With nothing carried the next attempt at this roster wears the same version again; with anything carried it takes a new version and names what you listed. Left out, the next attempt is refused \`RELEASE_VERSION_UNDECIDED\` until somebody says.`;
}

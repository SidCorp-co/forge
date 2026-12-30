// ISS-764 — prompt assembly for the release_batch job.
// Untrusted issue text is wrapped via markUntrusted (same as every state prompt).

import { JOB_ACT_HEADER } from '@forge/contracts/jobs';
import { OWNER_ASK_LIST } from '../guides/index.js';
import { runtimeLogHint } from '../integrations/deploy/index.js';
import { type TaughtValues, taughtBody } from '../knowledge/index.js';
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

const TAUGHT = {
  markedCommits: 'release-batch-marked-commits',
  cleanup: 'release-batch-cleanup',
  sites: 'release-batch-sites',
  outsideOne: 'release-batch-site-outside-one',
  outsideMany: 'release-batch-site-outside-many',
  runnerUnmet: 'release-batch-runner-unmet',
  reach: 'release-batch-reach',
  finishRecord: 'release-batch-finish-record',
  undeclared: 'release-batch-procedure-undeclared',
  repairForward: 'release-batch-repair-forward',
} as const;

type Taught = (slug: string, values?: TaughtValues) => Promise<string>;

/** Each issue's marked commit on its roster line (ISS-955); what the run checks of them is taught. */
function rosterLine(i: IssueSummary): string {
  const title = markUntrusted(i.title, { source: 'issue.title' });
  const at = i.markedCommit ? `marked at \`${i.markedCommit}\`` : 'no commit marked';
  return `- ${i.displayId} (${at}) — ${title}`;
}

async function renderMarkedCommits(issues: readonly IssueSummary[], taught: Taught) {
  if (!issues.some((i) => i.markedCommit)) return '';
  return `\n${await taught(TAUGHT.markedCommits)}\n`;
}

async function renderCleanup(c: CleanupCarried | null | undefined, taught: Taught) {
  if (!c) return '';
  return `\n${await taught(TAUGHT.cleanup, { run: c.run, head: c.head, branch: c.branch })}\n`;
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

/** What a finish over several production sites sends, and what it is refused without (ISS-1077, ISS-1139). */
async function renderSites(plan: ReleasePlan, taught: Taught): Promise<string> {
  const all = [...plan.channels.map((c) => c.site), ...plan.externalSites.map((s) => s.site)];
  if (all.length < 2) return '';
  const quoted = (names: readonly string[]) => names.map((n) => `\`${n}\``).join(', ');
  const external = plan.externalSites.map((s) => s.site);
  const outside =
    external.length === 0
      ? ''
      : ` ${await taught(external.length === 1 ? TAUGHT.outsideOne : TAUGHT.outsideMany, { sites: quoted(external) })}`;
  const sites = await taught(TAUGHT.sites, {
    count: String(all.length),
    names: quoted(all),
    outside,
  });
  return `\n\n${sites}`;
}

/**
 * The brief a release_batch job is pasted: its ids, roster and plan written out here, every
 * instruction read from the taught texts (REQ-140 BC-1), at the project's tiers.
 */
export async function buildReleaseBatchPrompt(args: BuildReleaseBatchPromptArgs): Promise<string> {
  const { runId, projectId, defaultBranch, path, issues, plan } = args;
  const taught: Taught = (slug, values) => taughtBody(slug, values, projectId);
  const roster = issues.map(rosterLine).join('\n');
  const baseLine = defaultBranch ? `\ndefaultBranch: ${defaultBranch}` : '';
  const production = path.production
    ? `\nproduction: environment \`${path.production.name}\`${path.production.declaration.deploysFrom ? `, deploys from \`${path.production.declaration.deploysFrom}\`` : ''}`
    : '';
  // what was true when the batch was cut: the box that took the job is in the batch context
  const unmet = args.releaseRunnerPreferenceMet
    ? ''
    : ` — ${await taught(TAUGHT.runnerUnmet, { accountKey: FINISH_ACCOUNT_KEY })}`;
  const runnerLine = plan.releaseRunnerLabel
    ? `\nrelease runner: this project prefers a box labelled \`${plan.releaseRunnerLabel}\`${unmet}`
    : '';
  const channelLines =
    plan.channels.length === 0
      ? 'deploy channel: none declared to Forge'
      : `deploy channel:\n${plan.channels.map(channelLine).join('\n')}`;
  const batchPath = releaseBatchPath(projectId, runId);
  const reach = await taught(TAUGHT.reach, {
    path: batchPath,
    projectId,
    runId,
    accountKey: FINISH_ACCOUNT_KEY,
    header: JOB_ACT_HEADER,
    skill: RELEASE_BATCH_SKILL,
  });

  return `## Batch Release

projectId: ${projectId}
runId: ${runId}
promotions: ${describeCrossings(path)}${baseLine}${production}${runnerLine}
${channelLines}

### Issues in this batch (${issues.length})
${roster}
${await renderMarkedCommits(issues, taught)}${await renderCleanup(args.cleanup, taught)}${args.runnerAutorelease ? `\n${args.runnerAutorelease}\n` : ''}
${reach}
${await renderProcedure(plan, projectId, taught)}
Start by reading the batch context: \`forge-runner api ${batchPath}\`.
`;
}

/**
 * The project's own release ritual and channel notes, verbatim: operator-authored, so not wrapped
 * as untrusted. Where it declares none, the taught text says so and where the method is (ISS-1276).
 */
async function renderProcedure(plan: ReleasePlan, projectId: string, taught: Taught) {
  const blocks: string[] = [
    plan.procedure
      ? `### This project's release procedure\n${plan.procedure}`
      : await taught(TAUGHT.undeclared, { accountKey: FINISH_ACCOUNT_KEY }),
  ];
  for (const channel of plan.channels) {
    if (!channel.instructions) continue;
    const named = channel.label ? `${channel.provider} [${channel.label}]` : channel.provider;
    blocks.push(`### Deploy channel notes (${named})\n${channel.instructions}`);
  }
  if (plan.channels.length > 0) {
    const record = await taught(TAUGHT.finishRecord, { accountKey: FINISH_ACCOUNT_KEY });
    blocks.push(`${record}${await renderSites(plan, taught)}`);
  }
  blocks.push(
    await taught(TAUGHT.repairForward, {
      logHint: runtimeLogHint(plan.channels, projectId),
      ownerAsks: OWNER_ASK_LIST,
    }),
  );
  return `\n${blocks.join('\n\n')}\n`;
}

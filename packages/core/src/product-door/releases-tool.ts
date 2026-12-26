// `forge_releases`: a project's releases as the Releases screen and the release page read them, and
// the two acts taken on one — naming it, and deciding the approval it waits on. Every action
// calls the service its REST route calls (`release-batch/version-routes.ts`, `release-page/routes.ts`).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { RELEASES_TOOL_ACTIONS } from '@forge/contracts/mcp-product';
import { ReleaseNamingSchema } from '@forge/contracts/release-notes';
import { RELEASE_STATES, type ReleaseState, type ReleaseSummary } from '@forge/contracts/releases';
import { z } from 'zod';
import { readDraftReleaseForecast } from '../forecast/index.js';
import { egressAs } from '../lib/data-egress.js';
import { RefusalError } from '../lib/refusal.js';
import {
  type ContextScopedMcpToolFactory,
  type McpContext,
  sourceOf,
  zodToMcpSchema,
} from '../lib/tool.js';
import { need } from '../lib/tool-args.js';
import { bodyRefusal } from '../middleware/zod-validator.js';
import { byRule, holds, onArg, requireDeclaredOn } from '../permissions/index.js';
import {
  decideApprovalOfVersion,
  draftReleaseIssueIds,
  listReleases,
  nameReleaseAs,
  parseDecision,
  readRelease,
  releaseToolView,
  type ViewerFacts,
} from '../release-batch/index.js';
import { nameInBackground, readReleasePage, refreshInBackground } from '../release-page/index.js';
import { parseArgs } from './args.js';
import { actorOf, forecastViewerOf, readAccess, readerOf } from './context.js';
import { type Progress, scopeProgress } from './progress.js';
import { runningKeysOf } from './work.js';

const LIST_MAX = 50;

const input = z.strictObject({
  action: z.enum(RELEASES_TOOL_ACTIONS),
  projectId: z.uuid(),
  version: z.string().min(1).max(40).optional().describe('the release version, e.g. 0.3.0'),
  state: z.enum(RELEASE_STATES).optional().describe('list: only releases in this state'),
  limit: z.number().int().min(1).max(LIST_MAX).optional(),
  view: z.string().max(40).optional().describe('page: user (default) or developer'),
  name: z.string().optional().describe('name: the release name, a few words'),
  summary: z.string().optional().describe('name: two or three sentences on what it brings'),
  decision: z.enum(['approve', 'return']).optional(),
  reason: z.string().optional().describe('decide: why; a return must say why'),
  carry: z
    .unknown()
    .optional()
    .describe(
      'decide approve: the unproven criteria carried by your word, [{ issue: "ISS-n", n, why }] or { all: true, why }',
    ),
});
type Input = z.infer<typeof input>;

const SHAPE =
  '{ action, projectId, version?, state?, limit?, view?, name?, summary?, decision?, reason?, carry? }';

const DESCRIPTION = `A project's releases: what shipped, what is drafted, what waits on approval, and the acts taken on one. Every answer about a release still moving carries \`progress\`: whether work is running now, and when it is likely done (the forecast's dates), or plainly why there is no date.
- action=list { projectId, state?, limit? }: releases newest first, each with version, state (${RELEASE_STATES.join(' | ')}), name, summary, releasedAt, issue count, requirements, what was verified, and whom it waits on. \`draft\` is the release now gathering issues: how many are still to land, which an agent is working on, and when it is likely in people's hands.
- action=get { projectId, version }: one release in full: what users get (notes by section), the requirements it completes, its issues with their proof, what stands in the way, the approval, every attempt at it.
- action=page { projectId, version, view? }: the release page a reader reads (user view, or developer for the technical notes).
- action=name { projectId, version, name, summary }: name a drafted or cut release. Needs project admin, as cutting does.
- action=decide { projectId, version, decision: approve | return, reason?, carry? }: decide the approval request the release run is waiting on, or, on a project that declares no production and so cuts no run, the drafted release itself. It needs releases.approve on the project, whoever holds it, and an approval is judged by the release approval checklist (refused CHECKLIST_INCOMPLETE naming the gap). An approval may carry unproven criteria by the approver's word: \`carry: [{ issue: "ISS-n", n, why }]\` or \`carry: { all: true, why }\`; each carried criterion is recorded on the approval and stays owed after the release, one not carried still refuses, and one proven or not on the release is refused RELEASE_CARRY_PROVEN or RELEASE_CARRY_UNKNOWN. A return must say why and carries nothing. Read the release (get) before you decide, and decide only when the person asked you to.`;

/**
 * When a product role reaches for the releases (ISS-1251), from how releases were read and decided
 * over MCP and the defects that shaped the acts (ISS-914, ISS-869, ISS-1189, ISS-1187, ISS-535, ISS-590).
 */
const CARDS = {
  list: {
    purpose:
      'Lists a project’s releases newest first: what shipped, the draft, and whom each waits on.',
    situations: [
      {
        when: 'a person asks what shipped lately, what is live, or what the next release holds and when',
        do: 'list and answer from each release’s state, issue count and progress; the draft’s progress says when it is likely out',
      },
      {
        when: 'a person asks what release waits on them',
        do: 'list with state awaiting_approval and read whom each waits on',
      },
    ],
    practice: [
      'A release’s issues and proof are releases.get’s; say a date only as the progress gives it.',
    ],
    example: { projectId: '<project uuid>', state: 'shipped', limit: 5 },
    redFlag: 'Saying when the draft is out from a date its progress does not give.',
    family: 'product.release',
    audience: ['person'],
    scenarios: ['the bot saying no release record existed while the list held it: ISS-1189'],
  },
  get: {
    purpose:
      'Reads one release in full: what users get, its issues and proof, what blocks it, its approval.',
    situations: [
      {
        when: 'a person asks what a release brings, which issues it carries, or why it does not go out',
        do: 'get it by version and answer from its notes, its issues with their proof, and what stands in the way',
      },
      {
        when: 'you are asked to approve or return a release',
        do: 'get it first and show the person what it carries and what is unproven before they decide',
      },
      {
        // ISS-1189: the bot said no release record existed while the release list held the shipped one
        when: 'another answer (the bot’s, a status line) says a release has no record or shipped nothing',
        do: 'get that version and say what its record holds',
      },
    ],
    practice: [
      'Read the version a person names; project.status sends a release without its issue list.',
    ],
    example: { projectId: '<project uuid>', version: '0.3.0' },
    redFlag:
      'Repeating that a release has no record, or shipped nothing, without getting that version.',
    family: 'product.release',
    audience: ['person'],
    scenarios: ['a release said to hold no record without getting that version: ISS-1189'],
  },
  page: {
    purpose:
      'Reads the release page as a reader reads it: user notes, or the developer’s technical ones.',
    situations: [
      {
        when: 'a person wants to read or pass on what a release does, in the words users get',
        do: 'read the page with the user view; developer adds the technical notes',
      },
    ],
    practice: ['The page is written for its reader; for proof and blockers read releases.get.'],
    example: { projectId: '<project uuid>', version: '0.3.0', view: 'user' },
    redFlag:
      'Reading proof or blockers off the page, which is written for its reader: releases.get holds them.',
    family: 'product.release',
    audience: ['person'],
    scenarios: ['a release page read for what it does in users’ words'],
  },
  name: {
    purpose: 'Names a drafted or cut release and says in a few sentences what it brings.',
    situations: [
      {
        when: 'a project admin asks you to name a release, or its page says it waits on its naming',
        do: 'read releases.get, then name it in a few words with two or three sentences on what users get',
        watch:
          'it needs project admin, as cutting does; a person without it is refused, so say who can',
      },
    ],
    practice: ['Name what users get, not the issue list or the version.'],
    example: {
      projectId: '<project uuid>',
      version: '0.3.0',
      name: 'Faster checkout',
      summary: 'Checkout takes one page instead of three. Saved cards fill themselves in.',
    },
    redFlag:
      'Naming a release without project admin (12 of 130 calls on forge refused forbidden, 2026-10-17..11-16), or naming it by its version or issue list.',
    family: 'product.release',
    audience: ['person'],
    scenarios: ['a release named without project admin: forbidden'],
  },
  decide: {
    purpose: 'Approves or returns the release a person is asked to approve, as their decision.',
    situations: [
      {
        when: 'the person who approves releases tells you to approve or return one',
        do: 'read releases.get, then decide with their reason in their words; a return must say why',
      },
      {
        // ISS-914: releases.decide approve was refused CHECKLIST_INCOMPLETE on 481 unproven criteria
        when: 'an approval is refused CHECKLIST_INCOMPLETE on criteria not proven, and the person accepts shipping them unproven',
        do: 'decide approve again with carry naming each criterion and their why, or { all: true, why } when they said all',
        watch:
          'each carried criterion stays owed after the release; a proven or unknown one is refused by name',
      },
    ],
    practice: [
      'Decide only when the person asked you to; it needs releases.approve on the project.',
      'On a project with no production the drafted release itself is what is decided.',
    ],
    example: {
      projectId: '<project uuid>',
      version: '0.3.0',
      decision: 'approve',
      reason: 'Checked the notes with the team; ship it.',
    },
    redFlag:
      'Deciding a release no person asked you to decide, or carrying unproven criteria they did not accept.',
    family: 'product.release',
    audience: ['person'],
    scenarios: ['an approval refused CHECKLIST_INCOMPLETE on 481 unproven criteria: ISS-914'],
  },
} satisfies Record<(typeof RELEASES_TOOL_ACTIONS)[number], CapabilityCardBody>;

async function viewerFactsOf(ctx: McpContext, projectId: string): Promise<ViewerFacts> {
  const access = await readAccess(ctx, projectId);
  return {
    ...actorOf(ctx),
    isAdmin: holds(access, 'project.admin'),
    mayApprove: holds(access, 'releases.approve'),
  };
}

/** Progress a cut release's state already decides: the run working, a person owed, or done. */
export function stateProgress(
  r: Pick<ReleaseSummary, 'state' | 'releasedAt' | 'waitingOn' | 'landedOn'> & {
    deployed?: boolean;
  },
): Progress | null {
  const wait = r.waitingOn.kind === 'none' ? null : r.waitingOn;
  const waits = wait ? `It waits on ${wait.who}${wait.act ? ` to ${wait.act}` : ''}.` : null;
  const byState: Record<Exclude<ReleaseState, 'draft'>, string> = {
    in_progress:
      'The release run is working on it now. No ETA: the forecast does not time a release run.',
    awaiting_approval: `Not running: ${waits ?? 'it waits on an approver.'} No date while it waits.`,
    returned: `Not running: the approver returned it. ${waits ?? ''} No date while it waits.`,
    // ISS-2188: a project declaring no production serves no release, so "shipped" alone read as running
    shipped:
      r.deployed === false
        ? `Released${r.releasedAt ? ` on ${r.releasedAt.slice(0, 10)}` : ''}, not deployed: this project declares no production environment, so nothing serves it. Nothing runs on it.`
        : `Shipped${r.releasedAt ? ` on ${r.releasedAt.slice(0, 10)}` : ''}. Nothing runs on it.`,
    landed: `Landed${r.landedOn ? ` on ${r.landedOn}` : ''}${r.releasedAt ? ` on ${r.releasedAt.slice(0, 10)}` : ''}; production does not serve it. ${waits ?? 'Nobody owes anything: the landing is its delivery.'}`,
    failed: 'It failed. Nothing runs on it.',
    aborted: 'It was aborted. Nothing runs on it.',
  };
  if (r.state === 'draft') return null;
  return {
    running: r.state === 'in_progress',
    eta: null,
    says: byState[r.state].replace(/\s+/g, ' ').trim(),
  };
}

/** The draft release's progress from the forecast, read through the egress rule as REST reads it. */
async function draftProgress(ctx: McpContext, projectId: string): Promise<Progress> {
  const access = await readAccess(ctx, projectId);
  const out = await egressAs(
    readerOf(ctx),
    projectId,
    'issue',
    await readDraftReleaseForecast(projectId, forecastViewerOf(ctx, access)),
    'the draft release',
  );
  if (!out.ok) throw new RefusalError([out.refusal], out.refusal.code);
  const running = await runningKeysOf(projectId, await draftReleaseIssueIds(projectId));
  return scopeProgress(out.value, running);
}

async function list(ctx: McpContext, i: Input) {
  const read = await listReleases(i.projectId, await viewerFactsOf(ctx, i.projectId));
  const rows = read.releases.filter((r) => !i.state || r.state === i.state);
  const limit = i.limit ?? 20;
  const draft = await draftProgress(ctx, i.projectId);
  return {
    counts: read.counts,
    production: read.production,
    approvalRequired: read.approvalRequired,
    total: rows.length,
    returned: Math.min(rows.length, limit),
    draft: {
      version: read.releases.find((r) => r.state === 'draft')?.version ?? null,
      progress: draft,
    },
    releases: rows.slice(0, limit).map((r) => ({
      version: r.version,
      state: r.state,
      // not deployed: no production serves it, so it is no project's current release (ISS-2188)
      current: r.deployed && r.current,
      deployed: r.deployed,
      stateLabel: r.stateLabel,
      name: r.name,
      summary: r.summary,
      releasedAt: r.releasedAt,
      issueCount: r.issueCount,
      requirements: r.requirements,
      verified: r.verified,
      waitingOn: { who: r.waitingOn.who, act: r.waitingOn.act },
      can: r.can,
      progress: r.state === 'draft' ? draft : stateProgress(r),
    })),
  };
}

async function get(ctx: McpContext, i: Input) {
  const { version } = need(i, 'get', 'version');
  const r = await readRelease(i.projectId, version, await viewerFactsOf(ctx, i.projectId));
  const progress = r.state === 'draft' ? await draftProgress(ctx, i.projectId) : stateProgress(r);
  return { ...releaseToolView(r), can: r.can, progress };
}

async function page(ctx: McpContext, i: Input) {
  const { version } = need(i, 'page', 'version');
  const access = await readAccess(ctx, i.projectId);
  return readReleasePage({
    projectId: i.projectId,
    version,
    view: i.view ?? 'user',
    viewer: {
      ...actorOf(ctx),
      isAdmin: holds(access, 'project.admin'),
      mayApprove: holds(access, 'releases.approve'),
      mayShare: holds(access, 'shares.write'),
    },
    onOwed: refreshInBackground,
    onNamingOwed: nameInBackground,
  });
}

async function name(ctx: McpContext, i: Input) {
  const { version, name, summary } = need(i, 'name', 'version', 'name', 'summary');
  // in the REST route's order (`version-routes.ts` PUT naming): its gate, its body's schema, then
  // the release, so one naming is refused alike at both doors (ISS-689 c2)
  await requireDeclaredOn(i.projectId, ctx.principal.userId, 'project.admin');
  const naming = ReleaseNamingSchema.safeParse({ name, summary });
  if (!naming.success) throw bodyRefusal(ReleaseNamingSchema, naming.error);
  return nameReleaseAs(i.projectId, version, naming.data, ctx.principal.userId);
}

async function decide(ctx: McpContext, i: Input) {
  const { version } = need(i, 'decide', 'version', 'decision');
  const decision = parseDecision({
    decision: i.decision,
    ...(i.reason === undefined ? {} : { reason: i.reason }),
    ...(i.carry === undefined ? {} : { carry: i.carry }),
  });
  const approval = await decideApprovalOfVersion({
    projectId: i.projectId,
    version,
    ...actorOf(ctx),
    decision,
  });
  return { act: decision.decision, version, approval };
}

const ACTIONS = { list, get, page, name, decide } as const;

export const forgeReleasesProductTool: ContextScopedMcpToolFactory = (ctx) => ({
  name: 'forge_releases',
  description: DESCRIPTION,
  inputSchema: zodToMcpSchema(input),
  cards: CARDS,
  source: sourceOf(import.meta.url),
  reach: 'project',
  route: '/api/projects',
  grant: {
    byAction: {
      list: 'projects:read',
      get: 'projects:read',
      page: 'projects:read',
      name: 'projects:write',
      decide: 'projects:write',
    },
  },
  // the REST twins declare the same on :projectId (release-batch/version-routes.ts,
  // release-page/routes.ts). decide is declared by its rule: RELEASE_VERSION_UNKNOWN and
  // RELEASE_APPROVAL_NOT_PENDING are refused before releases.approve is checked, which a floor
  // would reorder
  permission: {
    byAction: {
      list: onArg('project.read'),
      get: onArg('project.read'),
      page: onArg('project.read'),
      name: onArg('project.admin'),
      decide: byRule(
        'release-batch/approvals.ts:decideApprovalOfVersion',
        "releases.approve on the version's project, once the version and its pending approval are found",
      ),
    },
  },
  handler: async (args) => {
    const i = parseArgs(input, args, SHAPE);
    return ACTIONS[i.action](ctx, i);
  },
});

import { contentLanguageName } from '@forge/contracts/content-language';
import {
  RELEASE_NOTE_ADMIN_STEPS_MAX,
  RELEASE_NOTE_TITLE_WORDS_MAX,
} from '@forge/contracts/release-notes';
import type { IssueStatus, JobType } from '../../db/schema.js';
import { guideRef, OWNER_ASK_LIST } from '../../guides/index.js';
import { taughtBody } from '../../knowledge/index.js';
import { affordanceRows } from './affordance-cards.js';
import { stepToolReferenceText } from './drive-rules.js';
import { issueDoorsText } from './issue-doors.js';

type FactCategory = 'enum' | 'protocol' | 'format' | 'reference';
type FactTier = 'mandatory' | 'contextual';
type FactScope = 'global' | 'project-resolved';
type FactNamespace = 'forge' | 'project';

/**
 * Inputs a fact's `render()` may consult. Project-resolved facts read the
 * resolved fields (e.g. `ladder`); global facts ignore them. Kept optional so
 * a caller with no project context still gets a sensible default rendering.
 */
export interface FactRenderContext {
  projectId?: string | null;
  /** The pipeline stage the fact is being rendered for (drives `handoff`). */
  stage?: JobType | null;
  /** Resolved happy-path status ladder for this project (enabled stages). */
  ladder?: readonly IssueStatus[];
  /** The project's `kind='module'` labels, resolved by `./resolve.ts`. Empty
   *  or absent means the project has no taxonomy. */
  modules?: readonly ProjectModuleFact[];
  /** The project's content language tag (`vi`), which prose it stores in Forge is written in. */
  contentLanguage?: string;
}

export interface ProjectModuleFact {
  name: string;
  parentName: string | null;
}

export interface ForgeFact {
  /** Stable id used in `{{forge:<id>}}` and the REST surfaces. */
  id: string;
  title: string;
  category: FactCategory;
  tier: FactTier;
  scope: FactScope;
  namespace: FactNamespace;
  /** Stages this fact is most relevant to — drives Studio palette suggestions. */
  appliesTo?: readonly JobType[];
  version: number;
  /** Canonical text: the taught texts it reads, the project's own first, filled from `ctx`. */
  render(ctx?: FactRenderContext): Promise<string>;
  /**
   * Whether this fact belongs in THIS project's prompt at all. Absent means always.
   *
   * Distinct from `appliesTo`, which gates on the stage and is known statically: this gates on
   * resolved project data, so a fact about a feature a project does not use costs that project
   * nothing. `render()` must still return text without it — the author-time surface (Skill
   * Studio) previews every fact regardless of any one project.
   */
  relevant?(ctx: FactRenderContext): boolean;
}

const pidOf = (ctx?: FactRenderContext): string | undefined => ctx?.projectId ?? undefined;

/**
 * The operating affordances table, rendered from the orientation's cards; `proposed` adds, by card id,
 * the situations a project's lessons folded into a card, shown as proposed until its code carries them.
 */
export const operatingAffordancesText = (
  proposed: ReadonlyMap<string, readonly string[]> = new Map(),
  projectId?: string,
): Promise<string> =>
  taughtBody(
    'prompt-operating-affordances',
    { issueGuide: guideRef('what-is-an-issue'), rows: affordanceRows(undefined, proposed) },
    projectId,
  );

export const pipelineRulesText = async (projectId?: string): Promise<string> =>
  taughtBody(
    'prompt-pipeline-rules',
    {
      lifecycleGuide: guideRef('pipeline-and-issue-lifecycle'),
      ownerAsks: OWNER_ASK_LIST,
      issueDoors: issueDoorsText({ besideTable: true }),
      issueFlowGuide: guideRef('issue-flow'),
      affordances: await operatingAffordancesText(undefined, projectId),
    },
    projectId,
  );

/** The happy path of workflow `issue-lifecycle`: the steps of a run are progress inside
 *  `in_progress`, never statuses (ISS-54). */
export const CANONICAL_LADDER: readonly IssueStatus[] = [
  'open',
  'in_progress',
  'approved',
  'in_progress',
  'awaiting_release',
  'closed',
];

async function releaseNotesText(ctx?: FactRenderContext): Promise<string> {
  const taught = (slug: string, values: Record<string, string> = {}) =>
    taughtBody(slug, values, pidOf(ctx));
  return taught('prompt-release-notes-format', {
    titleWordsMax: String(RELEASE_NOTE_TITLE_WORDS_MAX),
    language: ctx?.contentLanguage
      ? await taught('prompt-release-notes-language-named', {
          languageName: contentLanguageName(ctx.contentLanguage),
          languageTag: ctx.contentLanguage,
        })
      : await taught('prompt-release-notes-language-unnamed'),
    adminStepsMax: String(RELEASE_NOTE_ADMIN_STEPS_MAX),
    changelog: await taught(
      ctx?.stage === 'drive'
        ? 'prompt-release-notes-changelog-drive'
        : 'prompt-release-notes-changelog-staged',
    ),
  });
}

const HANDOFF_KEYS: Partial<Record<JobType, string>> = {
  triage: 'summary, suggestedApproach, complexity, risks, affectedAreas',
  clarify: 'outcome, environment, stepsVerified[], rootCauseHypothesis, openQuestions',
  plan: 'planSummary, affectedFiles[], acceptanceChecklist[], unknowns',
  code: 'filesModified[], decisions[], verificationCommands[], knownLimitations[], commitSha',
  review: 'verdict, findings[], reviewedDiffSha',
  test: 'result, resultReason, failures[], flakyTests[]',
  fix: 'filesModified[], decisions[], reviewItemsResolved[], knownLimitations[]',
  drive: 'outcome, summary, workDone[], openQuestions[], commitSha',
};

const HANDOFF_UNIVERSAL_KEYS = 'step, schema_version: 1';

export const FORGE_FACTS: readonly ForgeFact[] = [
  {
    id: 'pipeline-rules',
    title: 'Pipeline rules & status discipline',
    category: 'protocol',
    tier: 'mandatory',
    scope: 'global',
    namespace: 'forge',
    version: 19,
    render: (ctx) => pipelineRulesText(pidOf(ctx)),
  },
  {
    id: 'mcp-tool-reference',
    title: 'Reaching Forge',
    category: 'reference',
    tier: 'mandatory',
    scope: 'global',
    namespace: 'forge',
    version: 4,
    render: (ctx) => stepToolReferenceText(pidOf(ctx)),
  },

  {
    id: 'release-notes-format',
    title: 'Release-notes field shape',
    category: 'format',
    tier: 'contextual',
    scope: 'global',
    namespace: 'forge',
    appliesTo: ['clarify', 'release', 'drive'],
    version: 8,
    render: (ctx) => releaseNotesText(ctx),
  },
  {
    id: 'handoff',
    title: 'Step handoff payload',
    category: 'format',
    tier: 'contextual',
    scope: 'global',
    namespace: 'forge',
    appliesTo: Object.keys(HANDOFF_KEYS) as JobType[],
    version: 5,
    render: async (ctx) => {
      const stage = ctx?.stage ?? null;
      const keys = stage ? HANDOFF_KEYS[stage] : undefined;
      const call = '`forge-runner api issue-step-contexts -X POST`';
      const body = keys
        ? `For the \`${stage}\` step, call ${call} with \`payload\`: \`${HANDOFF_UNIVERSAL_KEYS}, ${keys}\`.`
        : `Call ${call} with the structured payload for your step (triage/clarify/plan/code/review/test/fix each have a schema). Every one of them carries \`${HANDOFF_UNIVERSAL_KEYS}\` inside \`payload\` alongside its own fields.`;
      const tail =
        stage === 'drive'
          ? 'Nothing dispatches after you, so this is not context for a next step — it is the summary of the turn a human reads on the issue.'
          : 'Handoff is best-effort context for the next step; it moves nothing — the status move does.';
      return `## Step handoff (best-effort)
${body}
${tail}`;
    },
  },

  {
    id: 'worktree-protocol',
    title: 'Worktree isolation protocol',
    category: 'protocol',
    tier: 'contextual',
    scope: 'global',
    namespace: 'forge',
    appliesTo: ['code', 'fix', 'drive'],
    version: 4,
    render: (ctx) => taughtBody('prompt-worktree-protocol', {}, pidOf(ctx)),
  },
  {
    id: 'worktree-cleanup',
    title: "Remove this issue's worktree at release",
    category: 'protocol',
    tier: 'contextual',
    scope: 'global',
    namespace: 'forge',
    appliesTo: ['release', 'drive'],
    version: 2,
    render: (ctx) => taughtBody('prompt-worktree-cleanup', {}, pidOf(ctx)),
  },
  {
    id: 'module-attribution',
    title: "The issue's primary module",
    category: 'protocol',
    tier: 'contextual',
    scope: 'project-resolved',
    namespace: 'forge',
    appliesTo: ['drive'],
    version: 2,
    relevant: (ctx) => (ctx.modules?.length ?? 0) > 0,
    render: (ctx) => {
      const modules = ctx?.modules ?? [];
      const list =
        modules.length > 0
          ? modules
              .map((m) => `- ${m.name}${m.parentName ? ` (under ${m.parentName})` : ''}`)
              .join('\n')
          : '- (this project declares no modules — nothing to attribute to)';
      return taughtBody('prompt-module-attribution', { list }, pidOf(ctx));
    },
  },
] as const;

const FACT_BY_ID = new Map<string, ForgeFact>(FORGE_FACTS.map((f) => [f.id, f]));
export function listFacts(opts?: { tier?: FactTier; namespace?: FactNamespace }): ForgeFact[] {
  return FORGE_FACTS.filter(
    (f) =>
      (opts?.tier ? f.tier === opts.tier : true) &&
      (opts?.namespace ? f.namespace === opts.namespace : true),
  );
}

/** Render a fact by id, or `undefined` if unknown (callers decide the marker). */
export async function renderFact(id: string, ctx?: FactRenderContext): Promise<string | undefined> {
  return FACT_BY_ID.get(id)?.render(ctx);
}

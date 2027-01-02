/**
 * The whole method of an onboarding job, carried in its prompt (workflow project-onboarding rev 1,
 * tasks `analyse`, `draft`, `ask` and `revise`). The runner never branches on a job's type, so the
 * prompt is the only place the method lives. Its words are taught texts (`onboarding-*`, ISS-2431
 * c1): this file picks the variant each fact calls for and fills it.
 */

import { taughtBody } from '../knowledge/index.js';

export interface OnboardingPromptContext {
  projectId: string;
  projectName: string;
  onboardingId: string;
  conversationId: string;
  /** The project's data policy holds personal or health data: the data flow is mandatory. */
  sensitiveData: boolean;
  /** The repository the project document declares; with none, Forge records are the evidence. */
  repository: string | null;
  /** The branch work lands on (`source.git.defaultBranch`): the tree the analysis reads. */
  defaultBranch: string | null;
  roundsSent: number;
  reason?: string | null;
  /** What the person who started onboarding asked the drafts to cover, in their words. */
  request?: string | null;
}

const taught = (ctx: OnboardingPromptContext, slug: string, values: Record<string, string> = {}) =>
  taughtBody(`onboarding-${slug}`, values, ctx.projectId);

// the pane opens in the device binding's checkout as it stands, which can lag its remote by
// hundreds of commits; designs drawn from it describe a product that no longer exists
async function landedTree(ctx: OnboardingPromptContext): Promise<string> {
  const branch = ctx.defaultBranch ? `origin/${ctx.defaultBranch}` : null;
  return taught(ctx, 'landed-tree', {
    ref: branch ?? (await taught(ctx, 'default-branch')),
    onboarding_id: ctx.onboardingId,
    worktree_ref: branch ?? '<that branch>',
  });
}

// the thread has no chat assistant: what a person writes there is addressed to this job, so the
// job reads it at the start and again before it asks, and answers what it will not do in the batch
async function shared(ctx: OnboardingPromptContext, request: string | null | undefined) {
  return {
    project_id: ctx.projectId,
    project_name: ctx.projectName,
    onboarding_id: ctx.onboardingId,
    conversation_id: ctx.conversationId,
    tools: await taught(ctx, 'tools', { project_id: ctx.projectId }),
    thread: await taught(ctx, 'thread-requests', {
      request_quote: request ? await taught(ctx, 'thread-request-quote', { request }) : '',
    }),
    findings: await taught(ctx, 'findings'),
    questionnaire: await taught(ctx, 'questionnaire-rules', { round: String(ctx.roundsSent + 1) }),
  };
}

export async function analysePrompt(ctx: OnboardingPromptContext): Promise<string> {
  return taught(ctx, 'analyse', {
    ...(await shared(ctx, ctx.request)),
    reanalysis: ctx.reason ? await taught(ctx, 'reanalysis', { reason: ctx.reason }) : '',
    source: ctx.repository
      ? await taught(ctx, 'analyse-source-repository', { landed_tree: await landedTree(ctx) })
      : await taught(ctx, 'analyse-source-records'),
    data_flow: await taught(ctx, ctx.sensitiveData ? 'data-flow-sensitive' : 'data-flow-when-held'),
    code_map: await taught(ctx, 'code-map'),
  });
}

export async function revisePrompt(
  ctx: OnboardingPromptContext & { batchId: string },
): Promise<string> {
  return taught(ctx, 'revise', {
    ...(await shared(ctx, null)),
    batch_id: ctx.batchId,
    code_at: ctx.repository
      ? await taught(ctx, 'revise-code-at', { landed_tree: await landedTree(ctx) })
      : '',
  });
}

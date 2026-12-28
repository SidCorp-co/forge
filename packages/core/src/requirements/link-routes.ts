import {
  LINK_REQUIREMENT_CONTRACT_SHAPE,
  linkRequirementContractRequestSchema,
} from '@forge/contracts/requirements';
import {
  PUT_CRITERION_STEPS_SHAPE,
  putCriterionStepsRequestSchema,
} from '@forge/contracts/workflow-health';
import { Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { holdChatWrite } from '../middleware/chat-write-hold.js';
import { strictBody } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { flowResolved, workflowIdOf } from '../workflows/index.js';
import { linkContract, unlinkContract } from './contract-links.js';
import { putCriterionSteps } from './criterion-steps.js';
import { linkIssue, linkWorkflow, unlinkIssue, unlinkWorkflow } from './issue-links.js';
import {
  actorOf,
  answer,
  answerLink,
  type RequirementEnv,
  reqAnd,
  reqParam,
  viewQuery,
} from './route-kit.js';

export const requirementLinkRoutes = new Hono<RequirementEnv>();

/**
 * Linking and unlinking an issue is the agents' act, never a product page's (REQ-68 BC-6): the steward
 * and the master keep a requirement's issues through this door on their tokens; a person at the web,
 * on its session cookie, is refused by name and nothing is written.
 */
const agentsOnly: MiddlewareHandler<RequirementEnv> = async (c, next) => {
  if (!c.get('sessionCookie')) return next();
  return refused(
    c,
    [
      {
        code: 'REQUIREMENT_ISSUE_ACT_FORBIDDEN',
        path: '',
        detail:
          "a person links or unlinks no issue: the project's agents keep a requirement's issues, and a stuck one reaches you as a decision on the requirement",
      },
    ],
    'REQUIREMENT_ISSUE_ACT_FORBIDDEN',
  );
};

requirementLinkRoutes.post(
  '/:id/requirements/:req/issues',
  reqParam,
  viewQuery,
  requiresOnParam('project.write', 'id'),
  agentsOnly,
  strictBody(
    z.strictObject({ issue: z.string().trim().min(1).max(200), adoptPlan: z.boolean().optional() }),
    '{ issue, adoptPlan? } names the issue, by key or uuid; adoptPlan (needs requirements.approve) records its existing plan as written against the current revision',
  ),
  holdChatWrite('requirement_link'),
  async (c) => {
    const { id, req } = c.req.valid('param');
    return answerLink(
      c,
      await linkIssue({
        projectId: id,
        ref: req,
        actor: actorOf(c),
        issue: c.req.valid('json').issue,
        adoptPlan: c.req.valid('json').adoptPlan,
      }),
      'link_issue',
      c.req.valid('query').view,
    );
  },
);

requirementLinkRoutes.delete(
  '/:id/requirements/:req/issues/:issue',
  reqAnd({ issue: z.string().trim().min(1).max(200) }, ' and an issue'),
  viewQuery,
  requiresOnParam('project.write', 'id'),
  agentsOnly,
  holdChatWrite('requirement_link'),
  async (c) => {
    const { id, req, issue } = c.req.valid('param');
    return answerLink(
      c,
      await unlinkIssue({ projectId: id, ref: req, actor: actorOf(c), issue }),
      'unlink_issue',
      c.req.valid('query').view,
    );
  },
);

requirementLinkRoutes.post(
  '/:id/requirements/:req/workflows',
  reqParam,
  viewQuery,
  requiresOnParam('project.write', 'id'),
  strictBody(
    z.strictObject({ workflowId: z.string().trim().min(1).max(200) }),
    '{ workflowId } names a workflow of this project, by its uuid or its flow name',
  ),
  holdChatWrite('requirement_link'),
  async (c) => {
    const { id, req } = c.req.valid('param');
    const actor = actorOf(c);
    return answerLink(
      c,
      await linkWorkflow({
        projectId: id,
        ref: req,
        actor,
        workflowId: await workflowIdOf(id, c.req.valid('json').workflowId, actor.userId),
      }),
      'link_design',
      c.req.valid('query').view,
    );
  },
);

requirementLinkRoutes.post(
  '/:id/requirements/:req/contracts',
  reqParam,
  viewQuery,
  requiresOnParam('project.write', 'id'),
  strictBody(linkRequirementContractRequestSchema, LINK_REQUIREMENT_CONTRACT_SHAPE),
  holdChatWrite('requirement_link'),
  async (c) => {
    const { id, req } = c.req.valid('param');
    return answerLink(
      c,
      await linkContract({
        projectId: id,
        ref: req,
        actor: actorOf(c),
        contract: c.req.valid('json').contract,
      }),
      'link_contract',
      c.req.valid('query').view,
    );
  },
);

requirementLinkRoutes.delete(
  '/:id/requirements/:req/contracts/:project/:contract',
  reqAnd(
    { project: z.string().trim().min(1).max(63), contract: z.string().trim().min(1).max(63) },
    ', and the contract as <project>/<contract>',
  ),
  viewQuery,
  requiresOnParam('project.write', 'id'),
  holdChatWrite('requirement_link'),
  async (c) => {
    const { id, req, project, contract } = c.req.valid('param');
    return answerLink(
      c,
      await unlinkContract({
        projectId: id,
        ref: req,
        actor: actorOf(c),
        contract: `${project}/${contract}`,
      }),
      'unlink_contract',
      c.req.valid('query').view,
    );
  },
);

requirementLinkRoutes.delete(
  '/:id/requirements/:req/workflows/:workflowId',
  reqAnd({ workflowId: z.string().trim().min(1).max(200) }, ' and a workflow uuid or flow'),
  flowResolved('workflowId'),
  viewQuery,
  requiresOnParam('project.write', 'id'),
  holdChatWrite('requirement_link'),
  async (c) => {
    const { id, req, workflowId } = c.req.valid('param');
    return answerLink(
      c,
      await unlinkWorkflow({ projectId: id, ref: req, actor: actorOf(c), workflowId }),
      'unlink_design',
      c.req.valid('query').view,
    );
  },
);

requirementLinkRoutes.put(
  '/:id/requirements/:req/criteria/:code/steps',
  reqAnd({ code: z.string().regex(/^BC-[1-9][0-9]*$/) }, ' and a criterion code (BC-n)'),
  requiresOnParam('project.write', 'id'),
  strictBody(putCriterionStepsRequestSchema, PUT_CRITERION_STEPS_SHAPE),
  holdChatWrite('requirement_link'),
  async (c) => {
    const { id, req, code } = c.req.valid('param');
    return answer(
      c,
      await putCriterionSteps({
        projectId: id,
        ref: req,
        code,
        actor: actorOf(c),
        request: c.req.valid('json'),
      }),
    );
  },
);

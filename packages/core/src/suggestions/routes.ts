import {
  ACCEPT_SUGGESTION_SHAPE,
  acceptSuggestionRequestSchema,
  CREATE_SUGGESTION_SHAPE,
  createSuggestionRequestSchema,
  listSuggestionsQuerySchema,
  REVISE_SUGGESTION_SHAPE,
  rejectSuggestionRequestSchema,
  reviseSuggestionRequestSchema,
  SUGGESTION_STATUSES,
  type SuggestionResponse,
  suggestionSummaryOf,
} from '@forge/contracts/suggestions';
import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresByRule, requiresOnParam } from '../permissions/index.js';
import { listSuggestions } from './list.js';
import type { SuggestionActor } from './read.js';
import {
  acceptSuggestion,
  createSuggestion,
  rejectSuggestion,
  reviseSuggestion,
  type SuggestionOutcome,
  withdrawSuggestion,
} from './service.js';
import { targetRefOf } from './target.js';

export const suggestionRoutes = new Hono<{ Variables: AuthVars }>();

for (const path of ['/:id/suggestions', '/:id/suggestions/*']) {
  suggestionRoutes.use(path, requireAuth(), assertEmailVerified());
}

const badRequest = (message: string) =>
  new HTTPException(400, { message, cause: { code: 'BAD_REQUEST' } });

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);

const suggestionParam = zValidator(
  'param',
  z.object({ id: z.uuid(), sid: z.uuid() }),
  invalid('invalid path: a project uuid and a suggestion uuid'),
);

function actorOf(c: Context<{ Variables: AuthVars }>): SuggestionActor {
  const agency = c.get('agency');
  if (!agency) throw new Error('suggestions: a request reached its handler without an auth gate');
  return { userId: c.get('userId'), agency, deviceId: c.get('patDeviceId') ?? null };
}

function answer(c: Context, outcome: SuggestionOutcome) {
  if (!outcome.ok) return refused(c, outcome.refusals, 'SUGGESTION_REFUSED');
  const body: SuggestionResponse = {
    suggestion: outcome.suggestion,
    ...(outcome.effect ? { effect: outcome.effect } : {}),
    ...(outcome.acceptRefused ? { acceptRefused: outcome.acceptRefused } : {}),
    ...(outcome.warnings?.length ? { warnings: outcome.warnings } : {}),
  };
  return c.json(body, outcome.created ? 201 : 200);
}

suggestionRoutes.get(
  '/:id/suggestions',
  projectParam,
  requiresOnParam('project.read', 'id'),
  zValidator(
    'query',
    listSuggestionsQuerySchema,
    invalid(
      `invalid query: requirement?, issue?, feedback?, workflow?, status? (comma-separated: ${SUGGESTION_STATUSES.join(', ')}), view? (summary | full, full by default)`,
    ),
  ),
  async (c) => {
    const q = c.req.valid('query');
    const listed = await listSuggestions({
      projectId: c.req.valid('param').id,
      userId: c.get('userId'),
      target: targetRefOf(q),
      statuses: q.status,
    });
    if (q.view !== 'summary') return c.json(listed);
    return c.json({ ...listed, suggestions: listed.suggestions.map(suggestionSummaryOf) });
  },
);

suggestionRoutes.post(
  '/:id/suggestions',
  projectParam,
  requiresOnParam('project.write', 'id'),
  strictBody(createSuggestionRequestSchema, CREATE_SUGGESTION_SHAPE),
  async (c) => {
    const body = c.req.valid('json');
    const target = targetRefOf(body);
    if (!target) throw badRequest(`invalid body: ${CREATE_SUGGESTION_SHAPE}`);
    const actor = actorOf(c);
    return answer(
      c,
      await createSuggestion({
        projectId: c.req.valid('param').id,
        actor,
        producerKind: actor.agency === 'agent' ? 'agent' : 'person',
        producerId: actor.userId,
        kind: body.kind,
        target,
        baseRevision: body.baseRevision,
        payload: body.payload,
        model: body.model ?? null,
        rationale: body.rationale,
        supersedes: body.supersedes,
      }),
    );
  },
);

// accept, reject and revise are decided on the suggestion's row and refused by name in the
// SUGGESTION_REFUSED envelope, so each is declared by the rule forge_design's action names; no floor
const ACCEPT = requiresByRule(
  'suggestions/accept-gate.ts:acceptGateOf',
  "the suggestion's kind decides: suggestions.approve (for a revision_diff also the project's master outside strict), or the person a breakdown waits on",
);
const REJECT = requiresByRule(
  'suggestions/decide-gate.ts:suggestionDecideRefusal',
  "suggestions.approve (for a revision_diff also the project's master outside strict), or for a breakdown whoever `approvals.breakdown` lets accept it, refused by name in the SUGGESTION_REFUSED envelope",
);
const REVISE = requiresByRule(
  'suggestions/propose.ts:reviseSuggestion',
  "the suggestion's producer (project.write), or a holder of suggestions.approve",
);

const emptyBody = strictBody(z.strictObject({}), 'this action takes an empty object');

suggestionRoutes.post(
  '/:id/suggestions/:sid/accept',
  suggestionParam,
  ACCEPT,
  strictBody(acceptSuggestionRequestSchema, ACCEPT_SUGGESTION_SHAPE),
  async (c) => {
    const { id, sid } = c.req.valid('param');
    return answer(
      c,
      await acceptSuggestion({
        projectId: id,
        id: sid,
        actor: actorOf(c),
        reason: c.req.valid('json').reason,
      }),
    );
  },
);

suggestionRoutes.post(
  '/:id/suggestions/:sid/reject',
  suggestionParam,
  REJECT,
  strictBody(rejectSuggestionRequestSchema, '{ reason } says why'),
  async (c) => {
    const { id, sid } = c.req.valid('param');
    return answer(
      c,
      await rejectSuggestion({
        projectId: id,
        id: sid,
        actor: actorOf(c),
        reason: c.req.valid('json').reason,
      }),
    );
  },
);

suggestionRoutes.post(
  '/:id/suggestions/:sid/revise',
  suggestionParam,
  REVISE,
  strictBody(reviseSuggestionRequestSchema, REVISE_SUGGESTION_SHAPE),
  async (c) => {
    const { id, sid } = c.req.valid('param');
    const body = c.req.valid('json');
    return answer(
      c,
      await reviseSuggestion({
        projectId: id,
        id: sid,
        actor: actorOf(c),
        payload: body.payload,
        reason: body.reason,
      }),
    );
  },
);

suggestionRoutes.post(
  '/:id/suggestions/:sid/withdraw',
  suggestionParam,
  requiresOnParam('project.write', 'id'),
  emptyBody,
  async (c) => {
    const { id, sid } = c.req.valid('param');
    return answer(c, await withdrawSuggestion({ projectId: id, id: sid, actor: actorOf(c) }));
  },
);

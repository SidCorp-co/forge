// The case conversation record's REST surface (`@forge/contracts/cases:CASE_ROUTES`, ISS-1536): a
// project's cases are listed and opened under `/api/projects`, one case is read, said in and given
// another seat under `/api/cases`. Each route validates, calls one service function and answers.
// A case is internal to Forge: no route, and nothing behind one, mirrors it into an outside chat.

import {
  CASE_REFUSAL_CODES,
  CASE_STATES,
  type CaseRefusal,
  JOIN_CASE_SHAPE,
  joinCaseRequestSchema,
  LIST_CASES_SHAPE,
  listCasesQuerySchema,
  OPEN_CASE_SHAPE,
  openCaseRequestSchema,
  READ_CASE_SHAPE,
  readCaseQuerySchema,
  SAY_CASE_SHAPE,
  sayCaseRequestSchema,
} from '@forge/contracts/cases';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresByRule, requiresOnParam } from '../permissions/index.js';
import type { CaseActor } from './access.js';
import { listCases } from './read.js';
import { type CaseOutcome, joinCase, openCase, readCase, sayInCase } from './service.js';

const FALLBACK = CASE_REFUSAL_CODES[0];
const SEAT_RULE = 'cases/access.ts:caseReader';
const SEAT_WHY =
  'a case is read by a holder of project.read on its project or on a project one of its seats acts for, and said in by the seat the body names, which the service checks against the permission that seat carries (CASE_ROLE_PERMISSION) on the project it acts for; a caller outside both reads it as absent';

const projectParam = zValidator(
  'param',
  z.strictObject({ id: z.uuid() }),
  invalid('invalid path: /api/projects/<project id>/cases'),
);
const caseParam = zValidator(
  'param',
  z.strictObject({ caseId: z.uuid() }),
  invalid('invalid path: /api/cases/<case id>'),
);

const actorOf = (c: Context<{ Variables: AuthVars }>): CaseActor => {
  const agency = c.get('agency');
  if (!agency) throw new Error('cases: a request reached its handler without an auth gate');
  return { userId: c.get('userId'), agency };
};

function answer(c: Context, outcome: CaseOutcome, created = false) {
  if (!outcome.ok) return refused(c, outcome.refusals satisfies CaseRefusal[], FALLBACK);
  return c.json(outcome.value, created ? 201 : 200);
}

/**
 * The case routes, mounted at `/api` (so the paths below are whole): the gate is declared per path,
 * never `use('*')`, which at this mount would gate every route mounted after it.
 */
export const caseRoutes = new Hono<{ Variables: AuthVars }>();
caseRoutes.use('/projects/:id/cases', requireAuth(), assertEmailVerified());
caseRoutes.use('/cases/*', requireAuth(), assertEmailVerified());

caseRoutes.get(
  '/projects/:id/cases',
  projectParam,
  requiresOnParam('project.read', 'id'),
  zValidator('query', listCasesQuerySchema, invalid(`invalid query: ${LIST_CASES_SHAPE}`)),
  async (c) => {
    const { state, waitingOn } = c.req.valid('query');
    const states = state === undefined ? undefined : Array.isArray(state) ? state : [state];
    return c.json({
      states: CASE_STATES,
      cases: await listCases(c.req.valid('param').id, {
        seated: true,
        ...(states ? { states } : {}),
        ...(waitingOn ? { waitingOn } : {}),
      }),
    });
  },
);

caseRoutes.post(
  '/projects/:id/cases',
  projectParam,
  requiresOnParam('project.write', 'id'),
  strictBody(openCaseRequestSchema, OPEN_CASE_SHAPE),
  async (c) =>
    answer(c, await openCase(actorOf(c), c.req.valid('param').id, c.req.valid('json')), true),
);

caseRoutes.get(
  '/cases/:caseId',
  caseParam,
  requiresByRule(SEAT_RULE, SEAT_WHY),
  zValidator('query', readCaseQuerySchema, invalid(`invalid query: ${READ_CASE_SHAPE}`)),
  async (c) =>
    answer(c, await readCase(actorOf(c), c.req.valid('param').caseId, c.req.valid('query').after)),
);

caseRoutes.post(
  '/cases/:caseId/messages',
  caseParam,
  requiresByRule(SEAT_RULE, SEAT_WHY),
  strictBody(sayCaseRequestSchema, SAY_CASE_SHAPE),
  async (c) =>
    answer(c, await sayInCase(actorOf(c), c.req.valid('param').caseId, c.req.valid('json'))),
);

caseRoutes.post(
  '/cases/:caseId/participants',
  caseParam,
  requiresByRule(SEAT_RULE, SEAT_WHY),
  strictBody(joinCaseRequestSchema, JOIN_CASE_SHAPE),
  async (c) =>
    answer(c, await joinCase(actorOf(c), c.req.valid('param').caseId, c.req.valid('json')), true),
);

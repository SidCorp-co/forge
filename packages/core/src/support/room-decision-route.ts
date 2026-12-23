// The routes of the room-decision door (`room-decisions.ts`): the master records what a member decided,
// and the plan, build and judge of an issue read it (ISS-1885).

import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { refusalOf } from './refusals.js';
import { findRoomDecisions } from './room-decision-search.js';
import { recordRoomDecision, roomDecisionsOf, roomDecisionsOfQuestion } from './room-decisions.js';

const ITEM = z.string().trim().min(1).max(64);

export function mountRoomDecisionRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  routes.post(
    '/:id/support/room-decisions',
    zValidator('param', z.object({ id: z.uuid() }), invalid('invalid path: a project uuid')),
    requiresOnParam('project.write', 'id'),
    strictBody(
      z.strictObject({
        attachTo: ITEM.optional(),
        key: z
          .string()
          .trim()
          .min(1)
          .max(80)
          .regex(
            /^[a-z0-9][a-z0-9._-]*$/,
            'a stable key: lower case, digits, dot, dash, underscore',
          ),
        value: z.string().trim().min(1).max(500),
        by: z.string().trim().min(1).max(120),
        message: z.string().trim().min(1).max(200).optional(),
        question: z.uuid().optional(),
        supersedes: z.uuid().optional(),
        changed: z.string().trim().min(3).max(300).optional(),
      }),
      '{ attachTo?: FB-n | ISS-n | REQ-n (left out only for a question that stands on none), key, value, by: who decided, message?: rid/messageId, question?: the question it answers, supersedes?: the held row, changed?: what changed }',
    ),
    async (c) => {
      const out = await recordRoomDecision(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value, out.value.already ? 200 : 201);
    },
  );
  routes.get(
    '/:id/support/room-decisions',
    zValidator('param', z.object({ id: z.uuid() }), invalid('invalid path: a project uuid')),
    requiresOnParam('project.read', 'id'),
    zValidator(
      'query',
      z.object({
        attachTo: ITEM.optional(),
        question: z.uuid().optional(),
        about: z.string().trim().min(3).max(500).optional(),
      }),
      invalid(
        'invalid query: attachTo is FB-n, ISS-n or REQ-n, question is a question id, about is the subject in words',
      ),
    ),
    async (c) => {
      const { attachTo, question, about } = c.req.valid('query');
      const who = { userId: c.get('userId'), projectId: c.req.valid('param').id };
      if (about && !attachTo && !question) {
        const found = await findRoomDecisions(who, about);
        if (!found.ok) return refused(c, found.refusals, 'SUPPORT_REFUSED');
        return c.json(found.value);
      }
      if (!attachTo && !question) {
        return refused(
          c,
          [
            refusalOf(
              'SUPPORT_DECISION_TARGET_MISSING',
              '/attachTo',
              'name what to list: `attachTo` an FB-n, ISS-n or REQ-n, `question` the id of a question that stands on none of them, or `about` the subject in words to search the whole project',
            ),
          ],
          'SUPPORT_REFUSED',
        );
      }
      const out = attachTo
        ? await roomDecisionsOf(who, attachTo)
        : await roomDecisionsOfQuestion(who, question as string);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
}

// The doors an agent takes an owner's ask through (ISS-1855, REQ-130 BC-4): record it the moment it
// is taken, say a word on it as it moves, list what is held. Under the project's own grants:
// `project.write`, which a pane's checkout credential or a room session's account holds.

import {
  supportOwnerAskFileSchema,
  supportOwnerAskUpdateSchema,
} from '@forge/contracts/support-case';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import {
  fileOwnerAsk,
  type OwnerAskRow,
  ownerAsksOf,
  slippedAsk,
  updateOwnerAsk,
} from './owner-ask-store.js';

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);
const askParam = zValidator(
  'param',
  z.object({ id: z.uuid(), ask: z.uuid() }),
  invalid('invalid path: the project id and the ask id are uuids'),
);

const viewOf = (a: OwnerAskRow, now: Date) => ({
  id: a.id,
  askedBy: a.askedBy,
  source: a.source,
  what: a.what,
  carriedBy: a.carriedBy,
  dueAt: a.dueAt.toISOString(),
  status: a.status,
  waitsOn: a.waitsOn,
  issueId: a.issueId,
  note: a.note,
  lastUpdateAt: a.lastUpdateAt.toISOString(),
  slipped: slippedAsk(a, now),
  createdAt: a.createdAt.toISOString(),
});

export function mountOwnerAskRoutes(app: Hono<{ Variables: AuthVars }>): void {
  app.get(
    '/:id/support/owner-asks',
    projectParam,
    requiresOnParam('project.write', 'id'),
    noQuery,
    async (c) => {
      const now = new Date();
      const rows = await ownerAsksOf(c.req.valid('param').id, now);
      return c.json({ asks: rows.map((a) => viewOf(a, now)) });
    },
  );

  app.post(
    '/:id/support/owner-asks',
    projectParam,
    requiresOnParam('project.write', 'id'),
    strictBody(
      supportOwnerAskFileSchema,
      '{ askedBy, what, carriedBy, dueAt, source?, waitsOn?, issueId? }',
    ),
    async (c) => {
      const body = c.req.valid('json');
      const now = new Date();
      const out = await fileOwnerAsk(
        {
          projectId: c.req.valid('param').id,
          askedBy: body.askedBy,
          source: body.source ?? null,
          what: body.what,
          carriedBy: body.carriedBy,
          takenBy: c.get('userId'),
          dueAt: new Date(body.dueAt),
          waitsOn: body.waitsOn ?? null,
          issueId: body.issueId ?? null,
        },
        now,
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(viewOf(out.value, now), 201);
    },
  );

  app.patch(
    '/:id/support/owner-asks/:ask',
    askParam,
    requiresOnParam('project.write', 'id'),
    strictBody(supportOwnerAskUpdateSchema, '{ status?, note?, waitsOn?, dueAt?, issueId? }'),
    async (c) => {
      const { id, ask } = c.req.valid('param');
      const body = c.req.valid('json');
      const now = new Date();
      const out = await updateOwnerAsk(
        id,
        ask,
        {
          status: body.status,
          note: body.note,
          waitsOn: body.waitsOn,
          dueAt: body.dueAt ? new Date(body.dueAt) : undefined,
          issueId: body.issueId,
        },
        now,
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(viewOf(out.value, now));
    },
  );
}

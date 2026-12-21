// The doors an agent takes an owner's ask through (ISS-1855, REQ-130 BC-4): record it the moment it
// is taken, say a word on it as it moves, list what is held. Under the project's own grants:
// `project.write`, which a pane's checkout credential or a room session's account holds.

import {
  supportOwnerAskFileSchema,
  supportOwnerAskUpdateSchema,
} from '@forge/contracts/support-case';
import type { Hono } from 'hono';
import { z } from 'zod';
import { logger } from '../lib/logger.js';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { emitNotification } from '../notifications/index.js';
import { requiresOnParam } from '../permissions/index.js';
import { projectCreatorOf } from '../projects/index.js';
import {
  fileOwnerAsk,
  type OwnerAskRow,
  ownerAsksOf,
  slippedAsk,
  updateOwnerAsk,
} from './owner-ask-store.js';
import { handOwnerNotice } from './owner-notice.js';
import { type PromiseFlag, promiseFlagOf } from './promise-flag.js';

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

/**
 * A promise naming a later day with nothing that blocks or waits is flagged to the binding owner
 * (BC-7): the bell, and the chat he reads. The ask stays as written; the agent is told what it did.
 */
export async function flagLatePromise(
  projectId: string,
  ask: OwnerAskRow,
  now: Date,
): Promise<PromiseFlag | null> {
  if (ask.status !== 'open') return null;
  const flag = await promiseFlagOf({
    dueAt: ask.dueAt,
    now,
    waitsOn: ask.waitsOn,
    issueId: ask.issueId,
  });
  if (!flag) return null;
  const line = `${ask.carriedBy} promised ${flag.day} for "${ask.what.slice(0, 160)}" and named nothing that blocks or waits`;
  try {
    const owner = await projectCreatorOf(projectId);
    if (owner) {
      await emitNotification({
        userId: owner,
        projectId,
        ...(ask.issueId ? { issueId: ask.issueId } : {}),
        type: 'ops_alert',
        severity: 'warning',
        title: `A promise for ${flag.day} names nothing that blocks`,
        body: line,
        dedupeKey: `late-promise:${ask.id}:${ask.dueAt.toISOString()}`,
      });
    }
    await handOwnerNotice({
      projectId,
      kind: 'late-promise',
      lines: [line],
      ask: 'An agent promised the owner a later day on work nothing blocks. Put it to him in one line, in his language and your own words: what was promised and that a later day needs a stated blocker, which the agent has been asked to name or drop.',
    });
  } catch (err) {
    logger.error({ err, projectId, ask: ask.id }, 'owner-asks: the late-promise flag failed');
  }
  return flag;
}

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
      const flag = await flagLatePromise(c.req.valid('param').id, out.value, now);
      return c.json({ ...viewOf(out.value, now), ...(flag ? { flag } : {}) }, 201);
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
      const flag = await flagLatePromise(id, out.value, now);
      return c.json({ ...viewOf(out.value, now), ...(flag ? { flag } : {}) });
    },
  );
}

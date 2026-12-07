// The way back from a wrongful close or reopen (ISS-1653). A close that did not meet its criteria
// goes back to `awaiting_release`, and a reopen that was not work goes back to `closed`, each by a
// named act of the run that held the issue or an admin, with its merge mark and release notes
// untouched and nothing dispatched: neither status is one a builder takes. The edges themselves
// are the issue machine's (`closed` → `awaiting_release`, `reopen` → `closed`); the undo guard on
// them refuses a move that did not come through this door (`undo-guard.ts:undoFault`).

import { REASON_PARAGRAPH_MAX } from '@forge/contracts/comments';
import { Hono } from 'hono';
import { z } from 'zod';
import type { IssueStatus } from '../db/schema.js';
import { loadProjectAccess } from '../lib/authz.js';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { idParamSchema, notFound } from '../middleware/route-errors.js';
import { zValidator } from '../middleware/zod-validator.js';
import { requireDeclared, requiresOnResolved } from '../permissions/index.js';
import { transitionIssueStatus, transitionRefused } from './apply-transition.js';
import { transitionIssueRow } from './read-service.js';
import type { UndoAct } from './undo-guard.js';

/** Each undo act: the status it takes the issue back from, and the one it returns it to. */
export const UNDO_ACTS: Record<UndoAct, { from: IssueStatus; to: IssueStatus }> = {
  close: { from: 'closed', to: 'awaiting_release' },
  reopen: { from: 'reopen', to: 'closed' },
};

export const undoBodySchema = z
  .object({
    act: z.enum(['close', 'reopen']),
    reason: z.string().trim().min(1).max(REASON_PARAGRAPH_MAX),
  })
  .strict();

export const issueUndoRoutes = new Hono<{ Variables: AuthVars }>();

issueUndoRoutes.use('*', requireAuth(), assertEmailVerified());

/**
 * `POST /api/issues/:id/undo` `{ act: 'close' | 'reopen', reason }` — takes a wrongful close back to
 * `awaiting_release`, or a wrongful reopen back to `closed`. The caller holds `project.write`; the
 * move itself is the holder's or an admin's (`NOT_THE_HOLDER`). An issue not at the status the act
 * undoes is refused `UNDO_NOT_APPLICABLE`.
 */
issueUndoRoutes.post(
  '/:id/undo',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', 'the project of the issue `:id` names'),
  zValidator('json', undoBodySchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { act, reason } = c.req.valid('json');
    const issue = await transitionIssueRow(id);
    if (!issue) throw notFound('issue not found');
    requireDeclared(await loadProjectAccess(issue.projectId, c.get('userId')));
    const { from, to } = UNDO_ACTS[act];
    const status = issue.status as IssueStatus;
    if (status !== from) {
      throw transitionRefused(
        'UNDO_NOT_APPLICABLE',
        `the undo of a ${act} takes an issue at \`${from}\` back to \`${to}\`, and this one is at \`${status}\`. Nothing is undone.`,
        { act, from: status, expected: from },
      );
    }
    const result = await transitionIssueStatus(
      {
        id: issue.id,
        projectId: issue.projectId,
        status,
        reopenCount: issue.reopenCount,
      },
      to,
      restActor(c),
      { reason, transitionReason: reason, undo: act },
    );
    return c.json({
      id: result.id,
      status: result.status,
      reopenCount: result.reopenCount,
      transitionedAt: result.updatedAt,
    });
  },
);

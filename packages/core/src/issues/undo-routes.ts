// The way back from a wrongful close or reopen (ISS-1653). A close that did not meet its criteria
// goes back to `awaiting_release`, and a reopen that was not work goes back to `closed`, each by a
// named act of the run that held the issue or an admin, with its merge mark and release notes
// untouched and nothing dispatched: neither status is one a builder takes. The edges themselves
// are the issue machine's (`closed` → `awaiting_release`, `reopen` → `closed`); the undo guard on
// them refuses a move that did not come through this door (`undo-guard.ts:undoFault`). A drop made
// by mistake is undone here too (ISS-2314), by whoever may drop, to the status `drop-undo.ts` reads.

import { REASON_PARAGRAPH_MAX } from '@forge/contracts/comments';
import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/client.js';
import type { IssueStatus } from '../db/schema.js';
import { loadProjectAccess } from '../lib/authz.js';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { idParamSchema, notFound } from '../middleware/route-errors.js';
import { zValidator } from '../middleware/zod-validator.js';
import { requireDeclared, requiresOnResolved } from '../permissions/index.js';
import {
  type StatusTransitionResult,
  transitionIssueStatus,
  transitionRefused,
} from './apply-transition.js';
import { dropUndoVerdict } from './drop-undo.js';
import { transitionIssueRow } from './read-service.js';
import type { UndoAct } from './undo-guard.js';

/** Each undo act: the status it takes the issue back from, and the one it returns it to. */
export const UNDO_ACTS: Record<UndoAct, { from: IssueStatus; to: IssueStatus }> = {
  close: { from: 'closed', to: 'awaiting_release' },
  reopen: { from: 'reopen', to: 'closed' },
};

export const undoBodySchema = z
  .object({
    act: z.enum(['close', 'reopen', 'drop']),
    reason: z.string().max(REASON_PARAGRAPH_MAX).optional(),
  })
  .strict();

const moved = (result: StatusTransitionResult) => ({
  id: result.id,
  status: result.status,
  reopenCount: result.reopenCount,
  transitionedAt: result.updatedAt,
});

export const issueUndoRoutes = new Hono<{ Variables: AuthVars }>();

issueUndoRoutes.use('*', requireAuth(), assertEmailVerified());

/**
 * `POST /api/issues/:id/undo` `{ act: 'close' | 'reopen' | 'drop', reason }` — takes a wrongful close
 * back to `awaiting_release`, a wrongful reopen back to `closed`, or a mistaken drop back to the
 * status it was dropped from (else `on_hold`). The caller holds `project.write`; a close's or
 * reopen's undo is the holder's or an admin's (`NOT_THE_HOLDER`). An issue not at the status the act
 * undoes is refused `UNDO_NOT_APPLICABLE`, a missing or blank reason `TRANSITION_REASON_REQUIRED`,
 * and a drop's undo from 7 days after the drop on `UNDO_WINDOW_EXPIRED`.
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
    const status = issue.status as IssueStatus;
    const row = { id: issue.id, projectId: issue.projectId, status, reopenCount: issue.reopenCount };
    if (act === 'drop') {
      const undo = await dropUndoVerdict(db, row, reason);
      if ('fault' in undo) throw transitionRefused(undo.fault.code, undo.fault.detail, undo.fault.details);
      const result = await transitionIssueStatus(row, undo.target, restActor(c), {
        reason,
        transitionReason: reason,
      });
      return c.json(moved(result));
    }
    if (!reason?.trim()) {
      throw transitionRefused(
        'TRANSITION_REASON_REQUIRED',
        `the undo of a ${act} carries why it was wrong, as \`reason\`: a reason is required. Nothing is undone.`,
        { act, from: status },
      );
    }
    const { from, to } = UNDO_ACTS[act];
    if (status !== from) {
      throw transitionRefused(
        'UNDO_NOT_APPLICABLE',
        `the undo of a ${act} takes an issue at \`${from}\` back to \`${to}\`, and this one is at \`${status}\`. Nothing is undone.`,
        { act, from: status, expected: from },
      );
    }
    const result = await transitionIssueStatus(row, to, restActor(c), {
      reason,
      transitionReason: reason,
      undo: act,
    });
    return c.json(moved(result));
  },
);


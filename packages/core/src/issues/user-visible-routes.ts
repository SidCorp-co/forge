/**
 * Whether an issue's change is one a user can see (REQ-137 BC-1, ISS-1992). The mark is the lead's or
 * a reviewer's to make, never the builder's: a requirement is wanted only for a change a user can see,
 * so a builder marking its own work not user-visible would be choosing whether the work needs one.
 *
 *   PUT /api/issues/:id/user-visible   { userVisible: boolean, run? }
 *
 * A call made by a run declared `--role runner` (the building role, with or without its plugin
 * prefix) is refused `USER_VISIBLE_BY_BUILDER` and nothing is written. A person, a master, a reviewer,
 * a judge or a triage run may mark it. A change marked `false` goes straight to an issue, which core
 * has never required a requirement for; the mark is what a reader of the issue sees.
 */

import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/client.js';
import { refuser } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { idParamSchema, notFound } from '../middleware/route-errors.js';
import { zValidator } from '../middleware/zod-validator.js';
import { requiresOnResolved } from '../permissions/index.js';
import { callerBoxOf } from './caller-box.js';
import { declaredRunOf } from './criteria/verdict-role.js';
import { heldIssue, ISSUE_PROJECT } from './issue-route-ref.js';
import { runOfCall } from './pattern-runs.js';
import { isMasterSession, isParked, MASTER_RUN, masterSessionOn } from './user-visible-master.js';
import { markUserVisible } from './user-visible-share.js';

export const issueUserVisibleRoutes = new Hono<{ Variables: AuthVars }>();

const refuse = refuser<
  'USER_VISIBLE_BY_BUILDER' | 'USER_VISIBLE_RUN_UNKNOWN' | 'USER_VISIBLE_REFUSED'
>('USER_VISIBLE_REFUSED');

const bodySchema = z.strictObject({
  userVisible: z.boolean(),
  /** The run making the call, as a verdict names it (its box's name for it, or its first characters). */
  run: z.string().trim().min(1).max(200).optional(),
});

/** Whether a run declared as `role` builds: the `runner` role, bare or with its plugin's prefix. */
export const buildsAsRole = (role: string): boolean =>
  role.slice(role.lastIndexOf(':') + 1) === 'runner';

issueUserVisibleRoutes.put(
  '/:id/user-visible',
  requireAuth(),
  assertEmailVerified(),
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  zValidator('json', bodySchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { userVisible, run } = c.req.valid('json');
    const issue = await heldIssue(id, c.get('userId'), 'project.write');
    const actor = restActor(c);
    const box = await callerBoxOf(actor.id, c.get('patDeviceId') ?? null);
    let named = run;
    if (run === MASTER_RUN) {
      const master = box.deviceId ? await masterSessionOn(box.deviceId, issue.projectId) : null;
      if (!master) {
        throw refuse(
          'USER_VISIBLE_RUN_UNKNOWN',
          `\`run: "${MASTER_RUN}"\` names the project's live master session on the box making the call, and ${box.deviceId ? 'this box holds none for this project' : 'this call carries no box credential'}. Nothing was written.`,
          '/run',
        );
      }
      named = master;
    }
    const resolved = await runOfCall({
      projectId: issue.projectId,
      issueId: issue.id,
      box: box.deviceId,
      run: named,
    });
    if (!resolved.ok) {
      throw refuse(
        'USER_VISIBLE_RUN_UNKNOWN',
        resolved.refusals[0]?.detail ?? `\`run\` ${run ?? ''} names no live run of this box`,
        '/run',
      );
    }
    const declared = await declaredRunOf(db, resolved.value.session);
    const session = resolved.value.session;
    const callBox = resolved.value.box;
    const byMaster =
      callBox !== null &&
      declared === null &&
      session !== null &&
      (await isMasterSession(session, issue.projectId));
    if (byMaster && callBox !== null) await refuseMasterOffPark(issue, callBox);
    // a box's credential is shared by every run on it, so a call that names no declared run (the
    // issue's lease on the box is none, or its run declared no role) cannot be told from its
    // builder's: it is refused, never passed as a person's (REQ-137 BC-1)
    if (!byMaster && resolved.value.box !== null && declared === null) {
      throw refuse(
        'USER_VISIBLE_RUN_UNKNOWN',
        `this call carries a box's credential, which every run on that box shares, and it names no run declared with a role (this issue holds no lease on the box, or the run declared none), so it cannot be told from the building run's. Send \`run\` naming a live run of this box declared as a reviewer, a judge or the master; on a parked issue (needs_info or on_hold), which no run can be declared over, the master sends \`run: "${MASTER_RUN}"\` from its own session; or make the call with a person's credential. Nothing was written.`,
        '/run',
      );
    }
    if (declared && buildsAsRole(declared.role)) {
      throw refuse(
        'USER_VISIBLE_BY_BUILDER',
        `run ${declared.run} was declared \`--role ${declared.role}\`, which builds the change, and whether a change is user-visible is the lead's or a reviewer's to say, never its builder's (REQ-137 BC-1). Ask the master or a reviewer to mark it. Nothing was written.`,
        '/run',
      );
    }
    if (!(await markUserVisible(issue.id, userVisible, actor.id)))
      throw notFound('issue not found');
    return c.json({ issueId: issue.id, userVisible, markedBy: actor.id });
  },
);

/**
 * The master's own session marks only a parked issue, and only while no building run holds the issue's
 * lease on the box (ISS-2325 c3): on a working issue it declares a run as the master instead.
 */
async function refuseMasterOffPark(issue: { id: string; projectId: string }, box: string) {
  if (!(await isParked(issue.id))) {
    throw refuse(
      'USER_VISIBLE_RUN_UNKNOWN',
      `the master's own session marks only a parked issue (needs_info or on_hold), which no run can be declared over; this issue is not parked, so declare a run over it as the master and name that run. Nothing was written.`,
      '/run',
    );
  }
  const lease = await runOfCall({ projectId: issue.projectId, issueId: issue.id, box });
  const holder = lease.ok ? await declaredRunOf(db, lease.value.session) : null;
  if (holder && buildsAsRole(holder.role)) {
    throw refuse(
      'USER_VISIBLE_BY_BUILDER',
      `run ${holder.run}, declared \`--role ${holder.role}\`, holds this issue's lease on this box, so a call from it cannot be told from the master's. Whether a change is user-visible is the lead's or a reviewer's to say, never its builder's (REQ-137 BC-1). Nothing was written.`,
      '/run',
    );
  }
}

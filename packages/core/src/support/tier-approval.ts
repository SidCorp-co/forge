// ISS-2418 c4: a person's word in a room, recorded by any agent of the project, approves the act
// its tier policy holds; core checks the message, its author's role and that it names the act.

import { TIER_ACTS } from '@forge/contracts/tiers';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { actorFor, can, projectResource, requiresOnParam } from '../permissions/index.js';
import {
  approvingPermission,
  keepTierApproval,
  TIER_APPROVAL_MINUTES,
} from '../project-config/index.js';
import { memberMessage } from './channel-store.js';
import { roomRefusal } from './master-post.js';
import { namesTerm } from './names-the-act.js';
import { forgeUserOfWriter } from './ops-asker.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';
import { masterReach } from './post-reach.js';

const NAME = z.string().trim().min(1).max(200);
export const tierApprovalRequestSchema = z.strictObject({
  rid: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/, 'a Rocket.Chat room id'),
  thread: z.string().min(1).max(64),
  message: z.string().min(1).max(64),
  act: z.enum(TIER_ACTS),
  resource: z.strictObject({ kind: NAME, name: NAME }),
});
export type TierApprovalRequest = z.infer<typeof tierApprovalRequestSchema>;

export async function recordTierApproval(
  actor: { userId: string; projectId: string },
  input: TierApprovalRequest,
): Promise<OpsOutcome<unknown>> {
  const { rooms } = await masterReach(actor.projectId, input.rid);
  const at = rooms.find((r) => r.room.rid === input.rid);
  if (!at) return roomRefusal(actor.projectId, input.rid, rooms, 'Nothing was recorded.');
  const said = await memberMessage(at.room.id, input.message);
  if (!said || said.thread !== input.thread) {
    return no(
      'SUPPORT_TIER_APPROVAL_MESSAGE_UNKNOWN',
      '/message',
      `${input.message} is ${said ? `a message in thread ${said.thread}, not ${input.thread}` : `no member's message room ${input.rid} received`}: cite the person's own message in the thread where they gave their word. Nothing was recorded`,
    );
  }
  const person = await forgeUserOfWriter(
    at.room,
    { key: said.authorKey, label: said.author },
    undefined,
    actor.projectId,
  );
  if (!person.ok) return person;
  const who = said.author ? `@${said.author}` : `account ${said.authorKey}`;
  const permission = approvingPermission(input.resource.kind);
  const holds = await can(
    actorFor(person.value.userId, 'human'),
    permission,
    projectResource(actor.projectId),
  );
  if (!holds) {
    return no(
      'SUPPORT_TIER_APPROVAL_AUTHOR_LACKS_ROLE',
      '/message',
      `${who} wrote ${input.message} and does not hold ${permission} on this project, which approving ${input.act} on a ${input.resource.kind} needs: ask a person who holds it for their word in the room. Nothing was recorded`,
    );
  }
  if (!namesTerm(said.text, input.resource.name)) {
    return no(
      'SUPPORT_RULING_MESSAGE_NOT_THE_ACT',
      '/message',
      `${input.message} does not name \`${input.resource.name}\` in ${who}'s own words, so it approves nothing there: ask them in the room for their word naming it, then cite that message. Nothing was recorded`,
    );
  }
  if (said.text?.includes('?')) {
    return no(
      'SUPPORT_TIER_APPROVAL_MESSAGE_IS_A_QUESTION',
      '/message',
      `${input.message} asks a question, and a question approves nothing: ask ${who} for their plain word naming \`${input.resource.name}\`, then cite that message. Nothing was recorded`,
    );
  }
  const row = await keepTierApproval({
    projectId: actor.projectId,
    act: input.act,
    resource: input.resource,
    approvedBy: person.value.userId,
    recordedBy: actor.userId,
    cited: { rid: input.rid, thread: input.thread, message: input.message },
  });
  return {
    ok: true,
    value: {
      approval: row.id,
      act: input.act,
      resource: input.resource,
      approvedBy: person.value.label ?? person.value.key,
      expiresAt: row.expiresAt.toISOString(),
      says: `${who}'s word approves ${input.act} on ${input.resource.kind} \`${input.resource.name}\` for ${TIER_APPROVAL_MINUTES} minutes: make the act now with the same call that was refused; it is recorded with their word.`,
    },
  };
}

export function mountTierApprovalRoutes(routes: Hono<{ Variables: AuthVars }>): void {
  routes.post(
    '/:id/support/tier-approvals',
    zValidator('param', z.object({ id: z.uuid() }), invalid('invalid path: a project uuid')),
    requiresOnParam('project.read', 'id'),
    strictBody(
      tierApprovalRequestSchema,
      '{ rid: the room, thread, message: the person’s own message id, act: read | write | configure, resource: { kind, name } as the refusal named it }',
    ),
    async (c) => {
      const out = await recordTierApproval(
        { userId: c.get('userId'), projectId: c.req.valid('param').id },
        c.req.valid('json'),
      );
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value, 201);
    },
  );
}

// ISS-2418 c4: a person's word in a room, recorded by any agent of the project, approves the act
// its tier policy held; core checks the message, that it says yes (never a question, a refusal or a
// remark), that it names an act held before it was written, and that its author may decide it.

import { TIER_ACTS } from '@forge/contracts/tiers';
import type { Hono } from 'hono';
import { z } from 'zod';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, strictBody, zValidator } from '../middleware/zod-validator.js';
import { actorFor, can, projectResource, requiresOnParam } from '../permissions/index.js';
import {
  approvingPermission,
  type HeldAct,
  keepTierApproval,
  openHeldActs,
  TIER_APPROVAL_MINUTES,
} from '../project-config/index.js';
import { memberMessage } from './channel-store.js';
import { supportLive } from './live-ports.js';
import { roomRefusal } from './master-post.js';
import { namesTerm, readWord } from './names-the-act.js';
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
  const reading = readWord(said.text);
  if (reading !== 'yes') {
    return no(
      reading === 'question'
        ? 'SUPPORT_TIER_APPROVAL_MESSAGE_IS_A_QUESTION'
        : 'SUPPORT_TIER_APPROVAL_MESSAGE_NOT_A_YES',
      '/message',
      `${input.message} ${reading === 'question' ? 'asks a question' : 'says no yes of its own (it refuses, asks to wait, or only remarks or complains)'}, so it approves nothing: ask ${who} in the room whether they agree to ${input.act} \`${input.resource.name}\`, then cite the message where they say yes. Nothing was recorded`,
    );
  }
  const open = await openHeldActs(actor.projectId, said.at, input.act);
  const held = open.filter((h) => h.resources.some((r) => sameResource(r, input.resource)));
  if (held.length === 0) {
    const waiting = open.slice(0, 5).map(heldLabel).join('; ') || 'none';
    return no(
      'SUPPORT_TIER_APPROVAL_NOTHING_HELD',
      '/resource',
      `no ${input.act} on ${input.resource.kind} \`${input.resource.name}\` was held by this project's tier policy, unanswered, before ${input.message} was written, so it answers nothing: a word answers an act already held. Held now for a word of ${input.act}: ${waiting}. Nothing was recorded`,
    );
  }
  const answered = answeredBy(said.text, input.resource, held);
  if ('refusal' in answered) {
    return no(
      'SUPPORT_RULING_MESSAGE_NOT_THE_ACT',
      '/message',
      `${input.message} ${answered.refusal}: ask ${who} for their word naming the act they agree to, then cite that message. Nothing was recorded`,
    );
  }
  const fault = await deciderFault(actor.projectId, person.value.userId, answered.acts);
  if (fault)
    return no(
      fault.code,
      '/message',
      `${who} wrote ${input.message}, but ${fault.why}. Nothing was recorded`,
    );
  const cited = { rid: input.rid, thread: input.thread, message: input.message };
  const rows = [];
  for (const h of answered.acts) {
    rows.push(
      await keepTierApproval({
        projectId: actor.projectId,
        act: input.act,
        resource: input.resource,
        approvedBy: person.value.userId,
        recordedBy: actor.userId,
        cited,
        heldActId: h.id,
      }),
    );
  }
  const first = rows[0];
  if (!first) throw new Error('support: a tier approval answered no held act');
  return {
    ok: true,
    value: {
      approval: first.id,
      approvals: rows.map((r) => r.id),
      act: input.act,
      resource: input.resource,
      answers: answered.acts.map((h) => ({ door: h.door, command: h.ref, resources: h.resources })),
      approvedBy: person.value.label ?? person.value.key,
      expiresAt: first.expiresAt.toISOString(),
      says: `${who}'s word approves ${answered.acts.map(heldLabel).join('; ')}, once, within ${TIER_APPROVAL_MINUTES} minutes: make that act now with the same call that was held; it is recorded with their word, and any other act asks again.`,
    },
  };
}

type Resource = { kind: string; name: string };
const sameResource = (a: Resource, b: Resource) => a.kind === b.kind && a.name === b.name;
const heldLabel = (h: HeldAct) =>
  `${h.door ?? h.act} on ${h.resources.map((r) => `${r.kind} \`${r.name}\``).join(' and ')}`;
const actionOf = (h: HeldAct) => (h.door ?? '').replace(/^server\./, '');
const namesAction = (text: string | null, action: string) =>
  action !== '' && (namesTerm(text, action) || namesTerm(text, action.replace(/_/g, ' ')));

/**
 * The held acts a yes answers, each of which it names (ISS-2418 c4): a held server order by its
 * action, or by its machine where only one order waits there; any other act by a resource it was
 * held on beside the one cited, or by the cited one where only that act holds it.
 */
function answeredBy(
  text: string | null,
  cited: Resource,
  held: HeldAct[],
): { acts: HeldAct[] } | { refusal: string } {
  const orders = held.filter((h) => h.ref !== null);
  const byAction = orders.filter((h) => namesAction(text, actionOf(h)));
  const byOther = held.filter(
    (h) =>
      h.ref === null && h.resources.some((r) => !sameResource(r, cited) && namesTerm(text, r.name)),
  );
  const acts = [...byAction, ...byOther];
  if (acts.length > 0) return { acts };
  if (held.length === 1 && namesTerm(text, cited.name)) return { acts: held };
  return {
    refusal:
      held.length === 1
        ? `does not name ${heldLabel(held[0] as HeldAct)}`
        : `names none of the ${held.length} acts held on ${cited.kind} \`${cited.name}\` by itself (${held.map(heldLabel).join('; ')})`,
  };
}

/** Why the person may not decide these acts: a permission one of their resources needs, or a machine's set. */
async function deciderFault(
  projectId: string,
  userId: string,
  acts: HeldAct[],
): Promise<{
  code: 'SUPPORT_TIER_APPROVAL_AUTHOR_LACKS_ROLE' | 'SUPPORT_TIER_APPROVAL_NOT_AN_APPROVER';
  why: string;
} | null> {
  const needs = new Set(acts.flatMap((h) => h.resources.map((r) => approvingPermission(r.kind))));
  for (const permission of needs) {
    if (!(await can(actorFor(userId, 'human'), permission, projectResource(projectId)))) {
      return {
        code: 'SUPPORT_TIER_APPROVAL_AUTHOR_LACKS_ROLE',
        why: `they do not hold ${permission} on this project, which approving ${acts.map(heldLabel).join('; ')} needs: ask a person who holds it for their word in the room`,
      };
    }
  }
  for (const h of acts) {
    const outside = h.ref ? await supportLive().orderApproverFault(projectId, h.ref, userId) : null;
    if (outside) {
      return {
        code: 'SUPPORT_TIER_APPROVAL_NOT_AN_APPROVER',
        why: `${outside.detail}; so their word decides nothing there: ask one of the machine's approvers for their word`,
      };
    }
  }
  return null;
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

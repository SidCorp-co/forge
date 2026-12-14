// A room's standing delegation (ISS-1783, REQ-128 BC-1): what a project admin lets the room's agent
// do for the project with no per-act consent. It is a grant record on the binding's `roomSession`
// block, read from the binding on every use, so saving the binding is the whole switch and revoking
// it (the binding gone or off, or the block's `delegation` dropped) takes effect at the next act: no
// second record exists to drift. Three gates, each refusing by name:
//   - the write (`delegationWriteRefusals`, the binding door's): project.admin only, and only on a
//     binding whose rooms are team-only;
//   - the act (`delegationRefusal`, every delegated act's first call): the room's binding carries a
//     delegation naming the act, unexpired, and the room is still team-only;
//   - the record (`recordUnderDelegation`): the act is written on its issue beside who approved it.
// The acts themselves are not here (ISS-1784); this is the gate they all pass.

import type {
  RoomDelegation,
  RoomDelegationAct,
  SupportRoomConfig,
} from '@forge/contracts/support';
import { db } from '../db/client.js';
import { findBindingWithConnectionById } from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import { recordActivityTx } from '../issues/index.js';
import { actorFor, can, projectResource } from '../permissions/index.js';
import { granters, readersOfConfig } from './grants.js';
import { no, type Outcome } from './outcome.js';
import type { RoomRow } from './store.js';

/** The delegation a binding's config carries, or null: none is the default. */
export function delegationOf(config: unknown): RoomDelegation | null {
  return (config as RocketChatBindingConfig | null)?.roomSession?.delegation ?? null;
}

/**
 * Why the rooms a binding config names are not team-only, or null where every one is. A group the
 * binding names in `rids` is team-only when an operations block answers it, or the block that answers
 * it (the channel agent's, else the support one) resolves its readers to `team`; any group an outside
 * agent answers (`outsideRids`) has members Forge does not know, so none is team-only.
 */
export function outsidersReason(config: unknown): string | null {
  const c = (config ?? {}) as RocketChatBindingConfig;
  if ((c.outsideRids?.length ?? 0) > 0) {
    return `the binding names groups an outside agent answers (${(c.outsideRids ?? []).join(', ')}), whose members Forge does not know`;
  }
  if (c.operations) return null;
  const block: SupportRoomConfig | null = c.agent ?? c.support ?? null;
  const kind = c.agent ? 'agent' : 'support';
  for (const rid of c.rids ?? []) {
    if (readersOfConfig({ kind, rid }, block) !== 'team') {
      return `group ${rid} is read by the product's users, not by the team alone`;
    }
  }
  return null;
}

/**
 * The refusals of a binding write that saves or changes a delegation (the binding door's gate): the
 * writer holds project.admin on the project, and the binding's rooms are team-only. A write that
 * leaves the delegation as the binding held it asks for neither, so the rest of the block stays
 * editable by whoever writes it, and dropping a delegation narrows and needs nothing.
 */
export async function delegationWriteRefusals(args: {
  projectId: string;
  userId: string;
  config: Record<string, unknown>;
  held: Record<string, unknown> | null;
}): Promise<{ code: string; path: string; detail: string }[]> {
  const named = delegationOf(args.config);
  if (!named) return [];
  if (JSON.stringify(named) === JSON.stringify(delegationOf(args.held))) return [];
  const out: { code: string; path: string; detail: string }[] = [];
  if (!(await can(actorFor(args.userId), 'project.admin', projectResource(args.projectId)))) {
    out.push({
      code: 'SUPPORT_DELEGATION_NOT_ADMIN',
      path: '/roomSession/delegation',
      detail: `a standing delegation lets this project's room agent make ${named.acts.join(', ')} with no per-act consent, so only a project admin saves it, and you are not one; ${await granters(args.projectId)}. Nothing was saved`,
    });
  }
  const outsiders = outsidersReason(args.config);
  if (outsiders) {
    out.push({
      code: 'SUPPORT_DELEGATION_ROOM_HAS_OUTSIDERS',
      path: '/roomSession/delegation',
      detail: `a delegation applies only in a team-only room, and ${outsiders}; set readers: team on the block that answers the room, drop the outside groups, or drop the delegation. Nothing was saved`,
    });
  }
  return out;
}

/**
 * Null when `room`'s agent may make `act` under a standing delegation now. Otherwise the refusal
 * naming what is missing and who can grant it, checked in order: the binding is live and carries a
 * delegation naming the act, the delegation has not ended, the room is still team-only (re-read at
 * every act, so a room that later gains outsiders loses the delegation by name, never silently).
 */
export async function delegationRefusal(
  room: Pick<RoomRow, 'bindingId' | 'projectId'>,
  act: RoomDelegationAct,
  now: Date = new Date(),
): Promise<Outcome<never> | null> {
  const held = await delegationHeld(room, act, now);
  return held.ok ? null : held.refusal;
}

/**
 * The delegation `act` is made under, or the refusal `delegationRefusal` names: the one read of the
 * binding, so the act that proceeds records the very delegation (its note) it was checked against.
 */
export async function delegationHeld(
  room: Pick<RoomRow, 'bindingId' | 'projectId'>,
  act: RoomDelegationAct,
  now: Date = new Date(),
): Promise<{ ok: true; delegation: RoomDelegation } | { ok: false; refusal: Outcome<never> }> {
  const refuse = (...a: Parameters<typeof no>) => ({
    ok: false as const,
    refusal: no<never>(...a),
  });
  const pair = await findBindingWithConnectionById(room.bindingId);
  const delegation = pair?.binding.active ? delegationOf(pair.binding.config) : null;
  if (!delegation?.acts.includes(act)) {
    const held = delegation
      ? `This room is delegated ${delegation.acts.join(', ')}.`
      : 'This room holds no delegation.';
    const gone = pair?.binding.active
      ? ''
      : ' Its binding is gone or switched off, which revokes any delegation it carried.';
    return refuse(
      'SUPPORT_DELEGATION_NOT_GRANTED',
      '/act',
      `This room is not delegated \`${act}\`, so nothing was done. ${held}${gone} To delegate it, ${await granters(room.projectId)} (roomSession.delegation.acts).`,
    );
  }
  if (delegation.until && new Date(delegation.until).getTime() <= now.getTime()) {
    return refuse(
      'SUPPORT_DELEGATION_EXPIRED',
      '/act',
      `This room's delegation ended at ${delegation.until}, so \`${act}\` was not made. To renew it, ${await granters(room.projectId)} (roomSession.delegation.until).`,
    );
  }
  const outsiders = outsidersReason(pair?.binding.config);
  if (outsiders) {
    return refuse(
      'SUPPORT_DELEGATION_ROOM_HAS_OUTSIDERS',
      '/act',
      `A delegation applies only in a team-only room, and ${outsiders}, so \`${act}\` was not made under it. To restore it, ${await granters(room.projectId)}: make the room team-only.`,
    );
  }
  return { ok: true, delegation };
}

/**
 * Writes an act made under delegation on its issue: which act, the room binding that delegated it
 * and who approved it (the delegation's `note`), with the member's message quoted, so the record
 * says who decided. Throws where the write fails: an act with no record would make state lie.
 */
export async function recordUnderDelegation(input: {
  issueId: string;
  room: Pick<RoomRow, 'bindingId'>;
  act: RoomDelegationAct;
  actorId: string;
  message: { id: string; text: string };
  note: string;
}): Promise<void> {
  await recordActivityTx(db, {
    issueId: input.issueId,
    actor: { type: 'user', id: input.actorId, agency: 'agent' },
    action: 'delegated_act',
    payload: {
      act: input.act,
      binding: input.room.bindingId,
      approvedBy: input.note,
      messageId: input.message.id,
      message: input.message.text.slice(0, 600),
    },
  });
}

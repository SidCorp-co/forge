// Who may confirm a change to a running system in a channel agent's group (REQ-77 BC-10): a
// confirmer the binding names, the owner under owner mode, or a member the channel record holds,
// confirmed by a person, as Technical or Maintenance. A User, a Product member, a Bot, and a role
// the bot only inferred from messages, confirm nothing: what a message says about its writer is
// data, never a grant. A support group or an operations room has none of the third: its changes
// wait on its asker or its named confirmers, as before.

import type { SupportGrants, SupportProposalKind } from '@forge/contracts/support';
import { askerFilesByDefault, deciderFor, type RulingDeciderRead } from './deciders.js';
import { isConfirmer } from './grants.js';
import type { RoomRow } from './store.js';

/**
 * Whether the writer, by the username and id the chat server signed, may confirm a change that
 * waits on a confirmer.
 */
export async function mayConfirmChange(
  _room: RoomRow,
  grants: SupportGrants,
  writer: { key: string | null; label: string | null },
): Promise<boolean> {
  return isConfirmer(grants, writer);
}

/**
 * Why an asker's own request is their consent: the room lets them confirm, a ruling names them
 * decider, or it asks for a filing where no ruling says who decides one (ISS-1243 item 17).
 */
export type RequestConsent =
  | { by: 'confirmer' }
  | { by: 'asker' }
  | ({ by: 'decider' } & RulingDeciderRead);

/**
 * Whether an asker's own request is their consent to the change it asked for, whenever it was
 * written (ISS-915, ISS-953): the room already lets that writer confirm — the owner under owner
 * mode, a confirmer the binding names, or a member the channel record confirms in a confirm role —
 * or the project's rulings name them the one who decides that act (ISS-1042), or the act is a filing
 * and no ruling names who decides one (ISS-1243, `askerFilesByDefault`). Who that is stays
 * data on the binding, the record and the rulings; a role the bot only inferred is no grant. Null
 * otherwise.
 */
export async function requestIsConsent(
  room: RoomRow,
  grants: SupportGrants,
  asker: { key: string | null; label: string | null },
  act: SupportProposalKind,
  /** The project the proposal names by slug; the room's home where it names none (REQ-90 BC-12). */
  target?: string | null,
  rulingsOf?: string,
): Promise<RequestConsent | null> {
  if (await mayConfirmChange(room, grants, asker)) return { by: 'confirmer' };
  const ruling = await deciderFor(room, act, asker, target, rulingsOf);
  if (ruling) return { by: 'decider', ...ruling };
  // Forge's default where no ruling of the project says who decides a filing: whoever asks for one
  // is entitled to, so it is filed at once and nobody is asked "ok" (ISS-1243 item 17)
  return act === 'filing' && (await askerFilesByDefault(room.projectId)) ? { by: 'asker' } : null;
}

/** Who can confirm, as the thread and the session are told it. */
export function whoConfirms(_room: Pick<RoomRow, 'kind'>, grants: SupportGrants): string {
  const who = (grants.confirmers ?? []).map((c) => `@${c}`);
  if (grants.abilities.includes('owner_mode')) who.push('the owner');
  return who.join(' or ') || 'a confirmer this room names';
}

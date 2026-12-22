// What a receiver turn is told about its room's tree, in the brief it reads as it acts (ISS-2039,
// ISS-2040, REQ-143). The live judge found the pointer "read the guide first" followed in 12 of 28
// turns: where the guide was not read, the message was never placed, the branch never read and no
// ask reserved. So the method sits here, short, with the ids the turn needs; the guide holds the
// rest. Nothing here is enforced for the agent: a turn that ignores it is shown to the person (the
// unplaced list, the shadow report), never refused or done on its behalf.

import { NOTHING_TO_ADD } from './decline.js';
import type { WindowPlacement } from './tree-completion.js';

/** The messages of this turn's window that still wait to be placed, from the room's own record. */
export function toPlaceOf(placement: WindowPlacement): string[] {
  return placement.found ? placement.unplaced.map((m) => m.id) : [];
}

export function treeBriefLine(conversationId: string, toPlace: readonly string[]): string {
  const tree = `/api/conversations/${conversationId}/tree`;
  const message = toPlace[0];
  const named = toPlace.length
    ? `Message${toPlace.length > 1 ? 's' : ''} of this turn to place: ${toPlace.join(', ')}.`
    : 'No message of this turn is waiting.';
  const earlier = `GET ${tree}/unplaced lists any earlier message still waiting: place those too.`;
  const branch = message
    ? `GET ${tree}/branch?message=${message}`
    : `GET ${tree}/branch?message=<id>`;
  return [
    `This room keeps a message tree at ${tree} (guide: forge-runner api guides/channel-tree.md). ${named} ${earlier} In this order, before you write anything else:`,
    `1. Place every message of this turn, including one that needs no reply ("ok", "thanks"): POST ${tree}/place with your own wording of what it meant and its transcript id (see GET ${tree}/nodes for the point it belongs to).`,
    `2. Read its branch (${branch}) and answer from it.`,
    `3. Before you ask anyone a question: GET ${tree}/precedents and GET ${tree}/asks; act on a precedent that covers the case, and when an ask on the same subject is outstanding, do not ask again. A new ask is reserved first (POST ${tree}/asks), then sent, then marked sent.`,
    `4. A person who changes a decision of their own, in their message here, is recorded with POST ${tree}/decisions (decidedBy them, evidence their message, replaces the standing decision's id from GET ${tree}/decisions); only the person speaking can be recorded, and a decision stands against anyone else's message.`,
    `Where a message needs no reply, reply "${NOTHING_TO_ADD}" only after it is placed: a message completes once it is placed, never before.`,
  ].join('\n');
}

// Each post a door makes in the project's decision thread (ISS-2112 c5) is recorded with the waits it
// asks, so a reply there can be recorded against the one it answers (`venue-asks.ts`).

import { insertAction, type RoomRow } from './store.js';
import type { Destination } from './technical-channel.js';

export const VENUE_ASK = 'venue_ask';

/** A wait a post asks; `other` is one no chat reply can settle, counted so the post asks several. */
export type VenueItem = { kind: 'question' | 'case' | 'other'; id: string };

/** The items of a Needs you decision's ids (`question:<id>`, `case:<id>`, any other kind). */
export const venueItemsOf = (ids: readonly string[]): VenueItem[] =>
  ids.map((full) => {
    const [kind, id] = full.split(':', 2);
    return (kind === 'question' || kind === 'case') && id
      ? { kind, id }
      : { kind: 'other', id: full };
  });

export async function registerVenueAsks(
  room: RoomRow,
  thread: string,
  messageId: string | null,
  items: readonly VenueItem[],
): Promise<void> {
  if (!messageId || items.length === 0) return;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread,
    kind: 'routed',
    actorKind: 'core',
    tool: VENUE_ASK,
    input: { items },
    externalId: messageId,
  });
}

/** A post a door made in the decision thread (`venueThreadOf`), recorded with the waits whose page it links. */
export async function registerVenuePost(
  to: Destination,
  messageId: string | null,
  text: string,
  waits: readonly { id: string; link: string }[],
): Promise<void> {
  if (to.kind !== 'thread' || !to.venue) return;
  const named = waits.filter((w) => text.includes(w.link)).map((w) => w.id);
  await registerVenueAsks(to.room, to.thread, messageId, venueItemsOf(named));
}

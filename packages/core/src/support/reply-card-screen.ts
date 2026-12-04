// A reply's card is words a person reads (ISS-1562), so it passes what the reply's text passes: every
// string scrubbed of the room's secrets, then its words screened for the asker's door.

import type { Outcome } from './outcome.js';
import { cardWords, type ReplyCard } from './reply-attachments.js';
import { type SessionDoor, screenForThread } from './screen.js';
import type { RoomRow } from './store.js';
import { scrubbedForRoom } from './thread.js';

export async function screenedCard(
  room: RoomRow,
  conversationId: string | null,
  thread: string,
  door: SessionDoor,
  card: ReplyCard,
): Promise<Outcome<ReplyCard>> {
  const scrub = (s: string) => scrubbedForRoom(room, s);
  const clean: ReplyCard = {
    ...card,
    title: await scrub(card.title),
    state: await scrub(card.state),
    ...(card.key ? { key: await scrub(card.key) } : {}),
    ...(card.owner ? { owner: await scrub(card.owner) } : {}),
    ...(card.link ? { link: await scrub(card.link) } : {}),
    ...(card.fields
      ? {
          fields: await Promise.all(
            card.fields.map(async (f) => ({
              ...f,
              title: await scrub(f.title),
              value: await scrub(f.value),
            })),
          ),
        }
      : {}),
  };
  const admitted = await screenForThread(
    room,
    conversationId,
    thread,
    cardWords(clean),
    door,
    'reply',
  );
  return admitted.ok ? { ok: true, value: clean } : admitted;
}

// The language of the room a product question is put to (ISS-2111 c17): what its people write in, read
// from the thread the project names for decisions, else from the operations room it shares. A question
// in another language is refused by name (`questions/product-shape.ts`), so this reads the room only.

import { roomLanguageOf } from '../conversations/index.js';
import { decisionVenueOf, roomOfVenue } from './decision-venue.js';
import { workingRoomOf } from './project-thread.js';
import { roomAuth } from './thread.js';

/** The room a product question would go to and the language its people write in; null for a direct message, or a room nobody wrote in yet. */
export async function deciderRoomLanguage(
  projectId: string,
): Promise<{ language: 'vi' | 'en'; room: string } | null> {
  const venue = await decisionVenueOf(projectId);
  if (venue?.kind === 'dm') return null;
  const named = venue?.kind === 'thread' ? await roomOfVenue(projectId, venue) : null;
  const room = named ? (named.ok ? named.room : null) : await workingRoomOf(projectId);
  if (!room) return null;
  const namespace = await roomAuth(room).then(
    (a) => a.namespace,
    () => null,
  );
  if (!namespace) return null;
  const at = venue?.kind === 'thread' ? `${room.rid} ${venue.tmid}` : room.rid;
  const language = await roomLanguageOf('rocketchat', `${namespace} ${at}`);
  return language ? { language, room: room.rid } : null;
}

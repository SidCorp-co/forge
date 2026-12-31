// Where a morning reminder's direct message to an owner outside its thread goes (ISS-2112 c5): the
// project's decision thread where it names one, the owner @-mentioned there, else their direct room.

import { directRoomFor, openDirectRoom } from '../integrations/rocketchat/index.js';
import { venueThreadOf } from './decision-venue.js';
import { no, type Outcome } from './outcome.js';
import type { RoomRow } from './store.js';
import type { Destination } from './technical-channel.js';
import { roomAuth } from './thread.js';

export async function reminderDirectTo(
  room: RoomRow,
  projectId: string,
  owner: { mention?: string | null; chatIds?: readonly string[] | null; handle?: string | null },
  to: string,
): Promise<Outcome<{ dest: Destination; mention: string | null }>> {
  const venue = await venueThreadOf(projectId, '/direct');
  if (venue) {
    return venue.ok
      ? { ok: true, value: { dest: venue.value, mention: owner.mention ?? owner.handle ?? to } }
      : venue;
  }
  const { auth } = await roomAuth(room);
  const at = owner.mention
    ? await openDirectRoom(auth, owner.mention)
    : await directRoomFor(auth, owner.chatIds?.[0] ?? null);
  if (!at.ok) {
    return no(
      'SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE',
      '/direct',
      `${at.reason}, so nothing was posted to @${to}; leave them out and answer again`,
    );
  }
  return {
    ok: true,
    value: { dest: { kind: 'dm', rid: at.rid, user: owner.handle ?? to }, mention: null },
  };
}

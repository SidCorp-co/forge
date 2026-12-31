// Where a person is asked for a decision (REQ-136, ISS-2112): the project document's `decisionVenue`,
// a direct message named on purpose or one thread of a room, read here and nowhere else, so no
// project's choice is read from another's. A project that names none keeps the route it had, and a
// result says it used that default (`VenueSaid`). A venue the project's rooms cannot reach is refused
// by name, never replaced by the other route.

import type { DecisionVenue } from '@forge/contracts/support-technical';
import { readProjectDocument } from '../project-config/index.js';
import { no, type Outcome } from './outcome.js';
import { heldRoomsOfProject } from './rooms.js';
import type { RoomRow } from './store.js';
import type { Destination } from './technical-channel.js';

/** Whether the ask went where the project named, or where it goes when the project names nothing. */
export type VenueSaid = 'named' | 'default';

export async function decisionVenueOf(projectId: string): Promise<DecisionVenue | null> {
  return (await readProjectDocument(projectId))?.document.decisionVenue ?? null;
}

/** The project's own room whose id is the thread venue's, or the cause there is none. */
export async function roomOfVenue(
  projectId: string,
  venue: Extract<DecisionVenue, { kind: 'thread' }>,
): Promise<{ ok: true; room: RoomRow } | { ok: false; cause: string }> {
  const room = (await heldRoomsOfProject(projectId)).find((r) => r.rid === venue.rid);
  if (room) return { ok: true, room };
  return {
    ok: false,
    cause: `the project's \`decisionVenue\` names room ${venue.rid}, which is no room bound to this project, so nothing was asked there and nothing fell back to a direct message: bind that room to the project or name another venue`,
  };
}

/**
 * The thread a door that would direct-message a person for a decision posts in instead (ISS-2112
 * c5): the one the project names, or the refusal naming why it cannot be reached; null where the
 * project names no thread, so the door keeps its own route.
 */
export async function venueThreadOf(
  projectId: string,
  path: string,
): Promise<Outcome<Destination> | null> {
  const venue = await decisionVenueOf(projectId);
  if (venue?.kind !== 'thread') return null;
  const named = await roomOfVenue(projectId, venue);
  if (!named.ok) return no('SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE', path, named.cause);
  return { ok: true, value: { kind: 'thread', room: named.room, thread: venue.tmid, venue: true } };
}

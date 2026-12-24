// The live side of a bound room: it refuses and rewrites no post, and reads no meaning (REQ-138). A post is only
// flagged when an explicit stop stands in its own thread; a complaint alone pauses nothing (ISS-2138).

import type { RoomIncidentLine } from '@forge/contracts/room-incidents';
import { logger } from '../lib/logger.js';
import type { RoomLine } from './room-incident-read.js';
import {
  addPostAnyway,
  type IncidentRow,
  quoteOf,
  recentLines,
  stoppedIn,
  unansweredPostsOf,
} from './room-incident-store.js';
import { tellIncident } from './room-incident-tell.js';
import type { RoomRow } from './store.js';

export function tellSoon(incident: IncidentRow): void {
  void tellIncident(incident.id).catch((err) =>
    logger.error(
      { err, incident: incident.id },
      'support: a room incident is not told yet; the sweep tells it',
    ),
  );
}

export interface PostRead {
  /** The incident whose explicit stop holds the agent in the post's thread. */
  stopped: IncidentRow | null;
  unanswered: RoomIncidentLine[];
}

export async function readAgentPost(
  room: RoomRow,
  post: { messageId: string | null; thread: string; text: string },
): Promise<PostRead> {
  try {
    const now = new Date();
    const line: RoomLine = {
      ...post,
      who: 'agent',
      author: null,
      authorKey: null,
      at: now.toISOString(),
    };
    const stopped = await stoppedIn(room.id, post.thread);
    if (stopped) {
      await addPostAnyway(stopped.id, quoteOf(line));
      tellSoon(stopped);
    }
    const lines = await recentLines(room.id, now);
    return { stopped, unanswered: unansweredPostsOf(line, lines) };
  } catch (err) {
    logger.error(
      { err, roomId: room.id, messageId: post.messageId },
      'support: a post was made and its room could not be read for an incident',
    );
    return { stopped: null, unanswered: [] };
  }
}

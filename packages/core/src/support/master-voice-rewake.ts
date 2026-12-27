// A wake a box missed is sent again when it comes online (ISS-1963 c1): `master.wake` has no buffer, so a
// @babo request a converted room recorded while the box was off or disconnected stayed owed with nothing
// to start its master, and a box coming online warmed only rooms with a session. Each project the box
// serves that a converted room still owes is woken once, for its newest owed message; no room session starts.

import { db } from '../db/client.js';
import { wakeMasters } from './master-voice.js';
import { roomMessagesOwed } from './master-voice-owed.js';

/** Wakes the master of each of `projectIds` a converted room owes a message; returns the projects woken. */
export async function rewakeOwedMasters(projectIds: readonly string[]): Promise<string[]> {
  const woken: string[] = [];
  for (const projectId of projectIds) {
    const newest = (await roomMessagesOwed(projectId))
      .filter((m) => !m.answeredBy && !m.undeliverable)
      .at(-1);
    if (!newest) continue;
    await db.transaction((tx) => wakeMasters(tx, [projectId], newest.id));
    woken.push(projectId);
  }
  return woken;
}

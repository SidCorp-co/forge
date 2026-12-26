import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { notifications } from '../db/schema.js';

/**
 * Change the words of every unresolved notification carrying `resolutionKey`, in place: the same
 * notice says what is now true, and nobody is told a second time (ISS-2234 criterion 5, a master
 * outage whose box stopped retrying). Nothing is delivered again.
 *
 * @returns the number of notices reworded; 0 where none stands open under the key.
 */
export async function rewordNotifications(
  resolutionKey: string,
  words: { title: string; body: string },
): Promise<number> {
  if (!resolutionKey) return 0;
  const changed = await db
    .update(notifications)
    .set({ title: words.title, body: words.body })
    .where(and(eq(notifications.resolutionKey, resolutionKey), isNull(notifications.resolvedAt)))
    .returning({ id: notifications.id });
  return changed.length;
}

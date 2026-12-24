import type { Answerer } from './one-answerer.js';

/**
 * The answerer of a message after the receiver placed it (ISS-2193): the answerer and the voiced project
 * of one message are one fact. A master answerer follows the projects the receiver placed the message
 * on (`project` the first, `projects` all where it named several: a message on two projects is owed to both);
 * a session answerer, and a message the receiver placed on nothing, are left as they were.
 */
export function answererAfterPlacement(
  current: Answerer | null,
  placed: readonly string[],
): Answerer | null {
  const project = placed[0];
  if (current?.by !== 'master' || !project) return null;
  return placed.length > 1
    ? { by: 'master', project, projects: [...new Set(placed)] }
    : { by: 'master', project };
}

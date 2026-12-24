import type { Answerer } from './one-answerer.js';

/**
 * The answerer of a message after the receiver placed it (ISS-2193): the answerer and the voiced project
 * of one message are one fact. A master answerer follows the first project the receiver placed the message
 * on; a session answerer, and a message the receiver placed on nothing, are left as they were.
 */
export function answererAfterPlacement(
  current: Answerer | null,
  placed: readonly string[],
): Answerer | null {
  const project = placed[0];
  return current?.by === 'master' && project ? { by: 'master', project } : null;
}

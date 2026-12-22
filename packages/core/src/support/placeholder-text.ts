// A master's post or a check's finding is published once, with its content (ISS-2078). Words that are
// a placeholder, empty or one short token repeated (`x x x`), say nothing and reach a person before
// the real text does, so they are refused by name before anything is written to the room.

import { no, type Outcome } from './outcome.js';

/** The longest token that, repeated, reads as filler rather than as a word said twice. */
const FILLER_TOKEN_MAX = 4;

/** Which placeholder shape `text` is, or null where it carries content. */
export function placeholderShape(text: string): 'empty' | 'repeated' | null {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 'empty';
  const [first] = tokens;
  const one = first?.toLowerCase() ?? '';
  if (
    tokens.length >= 3 &&
    tokens.every((t) => t.toLowerCase() === one) &&
    one.length <= FILLER_TOKEN_MAX
  ) {
    return 'repeated';
  }
  // one run of a single mark (`xxx`, `...`)
  if (tokens.length === 1 && one.length >= 3 && new Set(one).size === 1) return 'repeated';
  return null;
}

/** The refusal for a placeholder text at `path`, naming the legal shape; null where it has content. */
export function placeholderRefusal(text: string, path: string): Outcome<never> | null {
  const shape = placeholderShape(text);
  if (!shape) return null;
  return no(
    'SUPPORT_POST_PLACEHOLDER',
    path,
    `${shape === 'empty' ? 'empty text' : 'a short token repeated (such as "x x x")'} is a placeholder, and a placeholder is never published: send the post once, with its real content (the words a person should read). Nothing was posted.`,
  );
}

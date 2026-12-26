// A post with no content is refused by name (ISS-2078): a master post or a check's finding of `x x x`
// passed the length floor and reached the room. No content is no letter or digit, or one short token
// repeated; a short real answer ("Done.", "OK") is a post.

import { no, type Outcome } from './outcome.js';

const SHORT_TOKEN = 3;

export function hasNoContent(text: string): boolean {
  const trimmed = text.trim();
  if (!/[\p{L}\p{N}]/u.test(trimmed)) return true;
  const tokens = trimmed.toLowerCase().split(/\s+/);
  return tokens.length > 1 && new Set(tokens).size === 1 && (tokens[0]?.length ?? 0) <= SHORT_TOKEN;
}

export function noContentRefusal(text: string, path: string): Outcome<never> | null {
  if (!hasNoContent(text)) return null;
  return no(
    'SUPPORT_POST_NO_CONTENT',
    path,
    `"${text.trim().slice(0, 40)}" says nothing: a post carries words a person reads (the result, the ask or the finding, in a sentence), never only punctuation or one short token repeated. Nothing was posted.`,
  );
}

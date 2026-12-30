// What a reason is made of: words, a few labels, and a length cap (ISS-1889). Its own file so the
// order door and the report withholder both read it without importing each other.

import { SERVER_COMMAND_LIMITS } from '@forge/contracts/servers';

/** One cap for every server reason, a command's note and a root_session's reason alike (ISS-2377). */
export const NOTE_MAX = SERVER_COMMAND_LIMITS.note;

const PROSE_WORD = /^[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*$/u;
const IDEOGRAPH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
// labels a reason may carry: a date, a time, an issue or requirement key, a short number
const LABEL =
  /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}Z?|[A-Z]{2,6}-\d{1,5}|\d{1,3}|[a-z]{1,4}\d{1,2}[a-z]?)$/;

export function isProseWord(raw: string): boolean {
  const w = raw.replace(/^[("'“‘]+/, '').replace(/[.,;:!?)"'”’]+$/, '');
  if (w === '') return true;
  if (LABEL.test(w)) return true;
  if (IDEOGRAPH.test(w)) return /^[\p{L}\p{M}]+$/u.test(w);
  return PROSE_WORD.test(w) && w.length <= 24 && !/\p{Ll}\p{Lu}/u.test(w);
}

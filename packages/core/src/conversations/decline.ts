// What a turn says when it has nothing to add, one definition for the lane core runs and the lane a
// box runs: the in-core turn (`assistant/turn-compose.ts`) and a runner-hosted receiver session
// (`conversation-agent-bridge.ts`) both read a reply that opens with it as "no reply needed".

/** What a turn says when it has nothing to add. */
export const NOTHING_TO_ADD = '(nothing to add)';

/**
 * What the room is told when a turn had nothing to say but left its message unplaced (ISS-2039): not
 * the "ended without an answer, ask again" of a turn that failed, because the person asked nothing.
 */
export const UNPLACED_NOTICE =
  'Noted. I have not filed this message in the room\u2019s record yet; it is listed as waiting, and my next turn here files it.';

/**
 * Did the turn decline? Case, punctuation and whatever it added after the sentinel are the model's;
 * the judgement is not.
 */
export function declinedTurn(text: string): boolean {
  return text.trim().toLowerCase().startsWith(NOTHING_TO_ADD);
}

/** What the turn wrote after the sentinel, for the log; empty when it wrote nothing more. */
export function declinedTail(text: string): string {
  const trimmed = text.trim();
  return trimmed
    .slice(NOTHING_TO_ADD.length)
    .replace(/^[\s.!—–-]+/, '')
    .trim();
}

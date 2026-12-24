// How long the agent waits between passes (ISS-2162). One pass is four reads per project (commands,
// two access-grants lists, session lines) and the fixed 5 s sleep made seven projects ask core about
// 14 times a second, 4,148 access-grants reads in 43 minutes, nearly all to hear "nothing". The wait
// grows while passes find nothing and while core answers slowly, and returns to `pollSeconds` the
// pass something is waiting.

/** The longest an idle agent waits: an approved command starts at most this late. */
export const IDLE_MAX_SECONDS = 30;
/** The wait is at least this many times how long the last pass took. */
export const SLOW_FACTOR = 2;

/**
 * @param {{ pollSeconds: number, idlePasses: number, passMs: number, failed: boolean }} last how the pass just ended went
 * @returns {number} seconds to wait before the next pass
 */
export function waitSeconds({ pollSeconds, idlePasses, passMs, failed }) {
  const cap = Math.max(pollSeconds, IDLE_MAX_SECONDS);
  const idle = pollSeconds * 2 ** Math.min(idlePasses + (failed ? 1 : 0), 6);
  const slow = (SLOW_FACTOR * passMs) / 1000;
  return Math.min(cap, Math.max(pollSeconds, idle, slow));
}

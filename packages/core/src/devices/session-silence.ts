import { SESSION_SILENCE_REAP_MS } from '@forge/contracts/run-standing';

export const SESSION_SILENCE_TIMEOUT_MS = SESSION_SILENCE_REAP_MS;

export const SESSION_SILENCE_TIMEOUT_S = Math.floor(SESSION_SILENCE_TIMEOUT_MS / 1000);

/** A box whose device last spoke inside this window is alive: its beat is late, not its box gone (ISS-2161). */
export const DEVICE_FRESH_MS = 3 * 60_000;

/**
 * The longest a session may stay silent while its device still heartbeats. Past it the runner is
 * alive but is not carrying the session, so the reaper ends it as before.
 */
export const DEVICE_DEFERRAL_CEILING_MS = 6 * SESSION_SILENCE_TIMEOUT_MS;

/**
 * Whether the reaper holds its hand over a silent session: its runner DEVICE still heartbeats, so the
 * silence is the runner's late beat and not a vanished box. The session stays as it is (running) for
 * the runner to confirm an end; no new status stands between, so every door that takes a live run
 * keeps taking it.
 */
export function deviceKeepsSessionAlive(input: {
  now: Date;
  lastBeatAt: Date;
  deviceSeenAt: Date | null;
}): boolean {
  if (!input.deviceSeenAt) return false;
  if (input.now.getTime() - input.deviceSeenAt.getTime() > DEVICE_FRESH_MS) return false;
  return input.now.getTime() - input.lastBeatAt.getTime() <= DEVICE_DEFERRAL_CEILING_MS;
}

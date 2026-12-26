/**
 * When an open item is late, decided once in core and carried on the forecast it belongs to
 * (`ForecastLate`), so no screen computes its own lateness: work under way that has run past the
 * p85 of similar landed work, or a person's turn left unanswered for over a day.
 */

import type { ForecastLate } from '@forge/contracts/forecast';

const MINUTE = 60_000;

function lateSince(reason: ForecastLate['reason'], at: number, now: Date): ForecastLate | null {
  const by = Math.floor((now.getTime() - at) / MINUTE);
  if (by < 1) return null;
  return { reason, since: new Date(at).toISOString(), byMinutes: by };
}

/** Work that began at `startedAt` is late once it has run past `cycleP85Minutes`, the p85 of its pool's landed cycles. */
export function lateAfterP85(
  startedAt: Date | null,
  cycleP85Minutes: number,
  now: Date,
): ForecastLate | null {
  if (!startedAt) return null;
  return lateSince('p85_passed', startedAt.getTime() + cycleP85Minutes * MINUTE, now);
}

/** The latest of several members' lateness: a scope is as late as its latest member. */
export function latestLate(members: readonly (ForecastLate | null)[]): ForecastLate | null {
  return members.reduce<ForecastLate | null>(
    (worst, m) => (m && (!worst || m.byMinutes > worst.byMinutes) ? m : worst),
    null,
  );
}

const spanOf = (minutes: number) =>
  minutes < 60 ? `${Math.max(1, Math.round(minutes))} min` : `${Math.round(minutes / 60)} h`;

/**
 * Lateness in a person's words beside `latestAt`, the latest date the same line shows: past it only
 * once that date has gone, counted from it; else longer than similar work, one clock a line (FB-1453).
 */
export function lateSaid(late: ForecastLate, latestAt: string | null): string {
  if (late.reason !== 'p85_passed')
    return `It is late: the wait is over a day old (${spanOf(late.byMinutes)} past).`;
  const now = Date.parse(late.since) + late.byMinutes * MINUTE;
  const latest = latestAt ? Date.parse(latestAt) : Number.NaN;
  return latest < now
    ? `It is late: past its latest date by about ${spanOf((now - latest) / MINUTE)}.`
    : `It is running longer than similar work, by about ${spanOf(late.byMinutes)}.`;
}

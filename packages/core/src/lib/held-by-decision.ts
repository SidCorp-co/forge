const NAMED_DATE =
  /(?<!\d)(\d{4})-(\d{2})-(\d{2})(T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?(?!\d)/gu;

/** Whether year, month and day name a day of the calendar: `Date.parse` rolls 02-30 into March. */
export function isCalendarDay(year: string, month: string, day: string): boolean {
  const at = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return (
    at.getUTCFullYear() === Number(year) &&
    at.getUTCMonth() === Number(month) - 1 &&
    at.getUTCDate() === Number(day)
  );
}

/**
 * The latest date a decision's condition names, at which it lapses whatever else it waits on
 * ("ISS-1885 is landed and live, or 2026-12-24, whichever comes first", ISS-2096 c34); null where it
 * names none and so holds while its act stays owed. A date reads as its start, 00:00 UTC, as an `until`.
 */
export function conditionLapsesAt(condition: string): Date | null {
  let latest: number | null = null;
  for (const m of condition.matchAll(NAMED_DATE)) {
    if (!isCalendarDay(m[1] as string, m[2] as string, m[3] as string)) continue;
    const at = Date.parse(m[4] ? m[0] : `${m[1]}-${m[2]}-${m[3]}`);
    if (!Number.isNaN(at) && (latest === null || at > latest)) latest = at;
  }
  return latest === null ? null : new Date(latest);
}

export const decisionEndsAt = (d: { until: Date | null; condition: string | null }): Date | null =>
  d.until ?? (d.condition ? conditionLapsesAt(d.condition) : null);

/**
 * The decision holding a wait that began at `since`, where one does now (ISS-1078): one recorded
 * after the wait began with a date still to come, or a condition whose own date, if it names one, is
 * still to come. Pure, so the requirement's standing (`requirements/standing-held.ts`) and the issue's
 * (`issues/standing.ts`, ISS-1751) read one rule.
 */
export function heldByDecision(
  d: { at: Date; why: string; until: Date | null; condition: string | null } | null,
  since: Date,
  now: Date,
): { why: string; until: string } | null {
  if (!d || d.at.getTime() < since.getTime()) return null;
  if (d.until) {
    return d.until.getTime() > now.getTime()
      ? { why: d.why, until: `until ${d.until.toISOString().slice(0, 10)}` }
      : null;
  }
  if (!d.condition) return null;
  const lapses = conditionLapsesAt(d.condition);
  if (lapses && lapses.getTime() <= now.getTime()) return null;
  return { why: d.why, until: `while ${d.condition}` };
}

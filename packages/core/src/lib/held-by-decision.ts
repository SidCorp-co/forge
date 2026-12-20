/**
 * The decision holding a wait that began at `since`, where one does now (ISS-1078): one recorded
 * after the wait began with a date still to come or a condition. Pure, so the requirement's standing
 * (`requirements/standing-held.ts`) and the issue's (`issues/standing.ts`, ISS-1751) read one rule.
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
  return d.condition ? { why: d.why, until: `while ${d.condition}` } : null;
}

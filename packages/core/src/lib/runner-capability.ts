/**
 * The one capability rule every path that places work on a box applies (ISS-1486, ISS-1494): what a
 * job needs of a box and what a box offers, matched in SQL and in TS. It sits here, below the
 * runners module and the device pick in `device-pool.ts`, so a placement path anywhere reads the
 * same rule and none restates it.
 */

import { type SQL, sql } from 'drizzle-orm';

/**
 * The capabilities a runner row offers: what its binding wrote, with `os` the platform of its
 * device. The derived `os` is on the right so a hand-written one can never win.
 */
export function effectiveCapabilitiesSql(runner: string): SQL {
  const r = sql.raw(runner);
  return sql`(COALESCE(${r}.capabilities, '{}'::jsonb) || jsonb_build_object('os', (SELECT cap_d.platform FROM devices cap_d WHERE cap_d.id = ${r}.device_id)))`;
}

/** A job's declared requirement as an object, `{}` where it declares none. */
export function requiredOfJobSql(job: string): SQL {
  const j = sql.raw(job);
  return sql`(CASE WHEN jsonb_typeof(${j}.payload -> 'requiredCapabilities') = 'object' THEN ${j}.payload -> 'requiredCapabilities' ELSE '{}'::jsonb END)`;
}

/**
 * Whether a runner may take work declaring `required`: it offers every capability named, and an
 * `exclusive` box takes only work that names something, so undeclared work never lands on a box
 * bound for one platform.
 */
export function runnerMeetsSql(runner: string, required: SQL): SQL {
  return capsMeetSql(effectiveCapabilitiesSql(runner), exclusiveSql(runner), required);
}

/** The `exclusive` mark of a runner row. */
export const exclusiveSql = (runner: string): SQL =>
  sql`(COALESCE(${sql.raw(runner)}.capabilities, '{}'::jsonb) @> '{"exclusive": true}'::jsonb)`;

/** What work that declares nothing requires: a resident master, a chat turn, a preview, an undeclared job. */
export const UNDECLARED_WORK: SQL = sql`'{}'::jsonb`;

/**
 * Whether a binding's `capabilities` carry the `exclusive` mark: the TS twin of
 * {@link exclusiveSql}, for a path that judges a row it already holds.
 */
export const isExclusive = (capabilities: unknown): boolean =>
  typeof capabilities === 'object' &&
  capabilities !== null &&
  (capabilities as { exclusive?: unknown }).exclusive === true;

/**
 * Whether a runner row may be handed work that declares nothing (a resident master, a chat turn, a
 * preview): the one rule every path that places such work on a box applies. An `exclusive` box is
 * not, so it is never chosen for it (ISS-1494). Work that declares something goes through
 * {@link runnerMeetsSql}, which holds this rule too.
 */
export const runnerTakesUndeclaredWorkSql = (runner: string): SQL =>
  runnerMeetsSql(runner, UNDECLARED_WORK);

/** {@link runnerMeetsSql} over columns a CTE already carries: its effective capabilities and its mark. */
export function capsMeetSql(caps: SQL, exclusive: SQL, required: SQL): SQL {
  return sql`(${caps} @> ${required} AND (NOT ${exclusive} OR ${required} <> '{}'::jsonb))`;
}

/**
 * What a job needs of a box and what a box offers, matched in one place (ISS-1486).
 *
 * A device's platform is a capability the router derives (`os`), never hand-written JSON; the
 * binding's own `capabilities` carry the rest (tooling, and `exclusive`). A job declares what it
 * needs in `payload.requiredCapabilities`, stamped from the issue's `needs:<platform>` label.
 */

import { type SQL, sql } from 'drizzle-orm';
import type { DevicePlatform } from '../db/device-vocabulary.js';
import {
  isPlatform,
  NEEDS_LABEL_PREFIX,
  needsLabelFault,
  VALID_PLATFORMS,
} from '../lib/needs-label.js';
import { badRequest } from '../middleware/route-errors.js';

export { isPlatform, NEEDS_LABEL_PREFIX, needsLabelFault };

/** A platform as a person reads it. */
export const PLATFORM_WORDS: Readonly<Record<DevicePlatform, string>> = {
  macos: 'macOS',
  linux: 'Linux',
  windows: 'Windows',
};

/**
 * Why `value` is not a requirement a job may declare, or null. `os` is one of the device
 * platforms; the other keys keep the shape the runners table already holds.
 */
export function requiredCapabilitiesFault(value: unknown): string | null {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return 'requiredCapabilities must be an object, for example {"os":"macos"}';
  }
  const v = value as Record<string, unknown>;
  if ('os' in v && !isPlatform(v.os)) {
    return `requiredCapabilities.os must be one of ${VALID_PLATFORMS}, not ${JSON.stringify(v.os)}`;
  }
  if ('skills' in v && !(Array.isArray(v.skills) && v.skills.every((s) => typeof s === 'string'))) {
    return 'requiredCapabilities.skills must be an array of strings';
  }
  if ('gpu' in v && typeof v.gpu !== 'boolean') return 'requiredCapabilities.gpu must be a boolean';
  if ('cpuArch' in v && typeof v.cpuArch !== 'string') {
    return 'requiredCapabilities.cpuArch must be a string';
  }
  if ('exclusive' in v) {
    return 'exclusive is a mark on a project binding (PATCH /api/projects/:id/runners/:runnerId), never something a job requires';
  }
  return null;
}

/**
 * Why `value` is not a binding's capabilities, or null. `os` is derived from the device's
 * platform and cannot be written; `exclusive: true` marks a box that takes only work that
 * declares what it needs.
 */
export function runnerCapabilitiesFault(value: Record<string, unknown> | undefined): string | null {
  if (!value) return null;
  if ('os' in value) {
    return 'capabilities.os is derived from the device platform and cannot be written; remove it';
  }
  if ('exclusive' in value && typeof value.exclusive !== 'boolean') {
    return 'capabilities.exclusive must be true or false: true makes this box take only jobs that declare what they need';
  }
  return null;
}

/**
 * The requirement an issue's labels declare: `{ os }` from its one `needs:<platform>` label, none
 * where it carries none. A fault names what was wrong: a label outside the vocabulary, or two
 * platforms for work that runs on one box.
 */
export function requiredCapabilitiesOfLabels(
  names: readonly string[],
): { required: { os: DevicePlatform } | null } | { fault: string } {
  const platforms = new Set<DevicePlatform>();
  for (const name of names) {
    const fault = needsLabelFault(name);
    if (fault) return { fault };
    if (name.startsWith(NEEDS_LABEL_PREFIX)) {
      platforms.add(name.slice(NEEDS_LABEL_PREFIX.length) as DevicePlatform);
    }
  }
  if (platforms.size > 1) {
    return {
      fault: `the issue carries more than one platform label (${[...platforms].map((p) => `${NEEDS_LABEL_PREFIX}${p}`).join(', ')}); its work runs on one box, so keep one`,
    };
  }
  const [only] = platforms;
  return { required: only ? { os: only } : null };
}

/** The requirement a job payload declares, empty where it declares none. */
export function requiredOfPayload(payload: unknown): Record<string, unknown> {
  const r = (payload as { requiredCapabilities?: unknown } | null)?.requiredCapabilities;
  return r && typeof r === 'object' && !Array.isArray(r) ? (r as Record<string, unknown>) : {};
}

/** What a waiting job's requirement reads as to a person: "a macOS device", "a device with the right tooling". */
export function requiredDeviceWords(required: Record<string, unknown>): string {
  const os = required.os;
  if (isPlatform(os)) return `a ${PLATFORM_WORDS[os]} device`;
  return 'a device with the capabilities it declares';
}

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

/** {@link runnerMeetsSql} over columns a CTE already carries: its effective capabilities and its mark. */
export function capsMeetSql(caps: SQL, exclusive: SQL, required: SQL): SQL {
  return sql`(${caps} @> ${required} AND (NOT ${exclusive} OR ${required} <> '{}'::jsonb))`;
}

/**
 * Refuses by name, as a 400 naming what is valid, a binding's `capabilities` that writes `os` or
 * marks `exclusive` with a non-boolean. A handler's check, never a schema refinement: the served
 * contract keeps the body's shape and a caller's version does not move with this rule.
 */
export function assertRunnerCapabilities(value: Record<string, unknown> | undefined): void {
  const fault = runnerCapabilitiesFault(value);
  if (fault) throw badRequest({ capabilities: fault });
}

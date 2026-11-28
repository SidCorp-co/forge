/**
 * The `needs:<platform>` label's name shape, shared by the label route that refuses a bad name
 * and the runners module that matches a job to a box (ISS-1486). It sits here, below both, so
 * neither module imports the other's face.
 */

import { type DevicePlatform, devicePlatforms } from '../db/device-vocabulary.js';

/** The label an issue carries to say its work needs a platform: `needs:macos`. */
export const NEEDS_LABEL_PREFIX = 'needs:';

export const VALID_PLATFORMS = devicePlatforms.join(', ');

export const isPlatform = (value: unknown): value is DevicePlatform =>
  typeof value === 'string' && (devicePlatforms as readonly string[]).includes(value);

/** Why a label name in the `needs:` namespace is refused (it names no platform), or null. */
export function needsLabelFault(name: string): string | null {
  if (!name.startsWith(NEEDS_LABEL_PREFIX)) return null;
  const platform = name.slice(NEEDS_LABEL_PREFIX.length);
  if (isPlatform(platform)) return null;
  return `the "${NEEDS_LABEL_PREFIX}" label namespace names the platform an issue's work needs, one of ${VALID_PLATFORMS} (for example "needs:macos"), not "${platform}"`;
}

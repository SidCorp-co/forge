// @direct-test-of scripts/runner-release-legs.mjs
//
// ISS-2337 c3 (debt 2300e023): a dev pre-release whose macOS leg GitHub gave no machine is published
// with Linux alone only through the named switch, its notes naming the missing platform; a stable
// release requires every platform and is refused naming the missing leg.

import { describe, expect, it } from 'vitest';
import { LINUX, releaseLegs, SWITCH } from './runner-release-legs.mjs';

const MAC = 'aarch64-apple-darwin';
const macUnacquired = { built: [LINUX], started: [LINUX] };

describe('a release whose macOS leg was not acquired', () => {
  it('publishes a dev pre-release with Linux alone under the switch, naming the missing asset', () => {
    const out = releaseLegs({
      ...macUnacquired,
      version: '0.18.0-dev.84',
      prerelease: true,
      switchOn: true,
    });
    expect(out.publish).toBe(true);
    expect(out.note).toContain(`Missing: ${MAC}`);
    expect(out.note).toContain(SWITCH);
  });

  it('publishes nothing for a dev pre-release with the switch off, naming it', () => {
    const out = releaseLegs({
      ...macUnacquired,
      version: '0.18.0-dev.84',
      prerelease: true,
      switchOn: false,
    });
    expect(out).toMatchObject({ publish: false });
    expect(out.error).toContain(SWITCH);
  });

  it('publishes nothing for a stable release, switch or not, naming the missing leg', () => {
    for (const switchOn of [true, false]) {
      const out = releaseLegs({ ...macUnacquired, version: '0.18.3', prerelease: false, switchOn });
      expect(out.publish).toBe(false);
      expect(out.error).toContain(`stable release and requires every platform: the ${MAC} build`);
    }
  });

  it('publishes nothing where a leg started and broke, or Linux is missing', () => {
    const base = { version: '0.18.0-dev.84', prerelease: true, switchOn: true };
    expect(releaseLegs({ ...base, built: [LINUX], started: [LINUX, MAC] }).publish).toBe(false);
    expect(releaseLegs({ ...base, built: [MAC], started: [MAC] }).publish).toBe(false);
  });

  it('publishes every platform as before when both legs finished', () => {
    const out = releaseLegs({
      built: [LINUX, MAC],
      started: [LINUX, MAC],
      version: '0.18.3',
      prerelease: false,
      switchOn: false,
    });
    expect(out).toEqual({ publish: true, note: expect.stringContaining('every platform') });
  });
});

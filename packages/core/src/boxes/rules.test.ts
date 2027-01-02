import { actKindOf, openBoxRequestSchema } from '@forge/contracts/boxes';
import { describe, expect, it } from 'vitest';
import { actFault, appFault, attachFault, deviceModeFault, modeFault, shotAct } from './rules.js';

describe('a box mode', () => {
  // ISS-2378 c1: ios is a box mode; a device with no Mac refuses it naming what that device lacks
  it('takes ios as a mode, and a device with no Mac refuses it naming the Mac it lacks', () => {
    expect(modeFault('ios')).toBeNull();
    const linux = {
      mode: 'ios' as const,
      serves: false,
      lacks: ['a macOS host with the iOS Simulator'],
      fix: null,
      cost: { memoryMb: 0, diskMb: 0, cpuCores: 0 },
      versions: {},
    };
    expect(deviceModeFault('ios', linux, true)).toEqual({
      code: 'BOX_MODE_UNAVAILABLE',
      detail:
        'this device cannot serve an ios box: it lacks a macOS host with the iOS Simulator. Fix: `forge-runner setup` on the device',
    });
    expect(deviceModeFault('ios', { ...linux, serves: true, lacks: [] }, true)).toBeNull();
  });

  it('refuses a mode that is no box mode, naming the four', () => {
    expect(modeFault('tv')?.detail).toBe(
      '"tv" is not a box mode: a box is one of browser, android, desktop, ios',
    );
    expect(modeFault('android')).toBeNull();
  });

  // ISS-2378 c2: only an ios box is handed a build to install
  it('refuses an app on a mode that installs none, and takes one on an ios box', () => {
    expect(appFault('browser', '/Users/qa/SidPeak.app')).toMatchObject({
      code: 'BOX_APP_INVALID',
      detail: expect.stringMatching(/^a browser box installs no app: `app` hands an ios box/),
    });
    expect(appFault('android', 'https://expo.dev/artifacts/eas/b.tar.gz')?.code).toBe(
      'BOX_APP_INVALID',
    );
    expect(appFault('ios', 'https://expo.dev/artifacts/eas/b.tar.gz')).toBeNull();
    expect(appFault('browser', undefined)).toBeNull();
  });

  it('takes an .apk on an android box and refuses an .aab naming the universal .apk to ask for (ISS-2284 c105)', () => {
    expect(appFault('android', 'https://expo.dev/artifacts/eas/owner.apk')).toBeNull();
    expect(appFault('android', '/home/qa/builds/orvio-owner.apk?sig=1')).toBeNull();
    expect(appFault('android', 'https://expo.dev/artifacts/eas/owner.aab')).toMatchObject({
      code: 'BOX_APP_INVALID',
      detail: expect.stringContaining(
        'is an .aab, the bundle a store takes, which no device installs',
      ),
    });
    expect(appFault('android', '/home/qa/owner.zip')?.detail).toBe(
      "an android box installs an .apk, and /home/qa/owner.zip is none: hand it the store build's .apk",
    );
    expect(appFault('desktop', '/home/qa/owner.apk')?.code).toBe('BOX_APP_INVALID');
  });

  it('reads `phone` on an android box while a person holds it (ISS-2284 c106 c107), and writes `set keyboard` and `set viewport`', () => {
    expect(actKindOf('android', ['phone', 'shot', '--keyboard'])).toBe('read');
    expect(actKindOf('android', ['set', 'keyboard', 'gboard'])).toBe('write');
    expect(actKindOf('android', ['set', 'viewport', '360', '720'])).toBe('write');
    expect(actKindOf('browser', ['phone'])).toBe('write');
  });

  // ISS-2426 c4 c5: the keyboard-open shot is evidence on the issue, as an ios screenshot is
  it('takes the shot of a screenshot act and of an android `phone shot`, and of no other act', () => {
    expect(shotAct('ios', ['screenshot'])).toBe(true);
    expect(shotAct('android', ['phone', 'shot', '--keyboard'])).toBe(true);
    expect(shotAct('android', ['phone', 'shot'])).toBe(true);
    expect(shotAct('android', ['phone'])).toBe(false);
    expect(shotAct('browser', ['phone', 'shot'])).toBe(false);
    expect(shotAct('android', ['press', '@e3'])).toBe(false);
  });

  it('reads an app only as an absolute path on the device or an https URL', () => {
    const app = (v: string) => openBoxRequestSchema.safeParse({ mode: 'ios', app: v }).success;
    expect(app('https://expo.dev/artifacts/eas/abc.tar.gz')).toBe(true);
    expect(app('/Users/qa/builds/SidPeak.app')).toBe(true);
    expect(app('http://expo.dev/artifacts/eas/abc.tar.gz')).toBe(false);
    expect(app('builds/SidPeak.app')).toBe(false);
    expect(app('')).toBe(false);
  });

  it('refuses a mode the device lacks with what it lacks and the fix', () => {
    const report = {
      mode: 'android' as const,
      serves: false,
      lacks: ['adb', 'kvm group'],
      fix: '`forge-runner setup`',
      cost: { memoryMb: 4096, diskMb: 512, cpuCores: 3 },
      versions: {},
    };
    expect(deviceModeFault('android', report, true)?.detail).toBe(
      'this device cannot serve an android box: it lacks adb, kvm group. Fix: `forge-runner setup`',
    );
    expect(
      deviceModeFault('desktop', { ...report, mode: 'desktop', lacks: ['xvfb'] }, true)?.detail,
    ).toBe('this device cannot serve a desktop box: it lacks xvfb. Fix: `forge-runner setup`');
    expect(deviceModeFault('android', { ...report, serves: true }, true)).toBeNull();
    expect(deviceModeFault('android', null, false)?.code).toBe('BOX_MODE_UNAVAILABLE');
  });
});

describe("an agent's act while a person holds the box", () => {
  const held = { name: 'Chuong', since: new Date('2026-11-17T10:00:00Z') };

  it('refuses a write, naming who and since when', () => {
    const fault = actFault('person', actKindOf('browser', ['click', '@e22']), held);
    expect(fault?.code).toBe('BOX_HELD_BY_PERSON');
    expect(fault?.detail).toContain('Chuong has held it since 2026-11-17T10:00:00.000Z');
  });

  it('lets a read through, and an unlisted verb is a write', () => {
    expect(actFault('person', actKindOf('browser', ['snapshot', '-i']), held)).toBeNull();
    expect(actKindOf('android', ['eval', '1'])).toBe('write');
    expect(actKindOf('desktop', [])).toBe('write');
  });

  it('lets the agent write once the box is back at agent', () => {
    expect(actFault('agent', 'write', null)).toBeNull();
    expect(actFault('opening', 'read', null)?.code).toBe('BOX_NOT_READY');
    expect(actFault('closed', 'read', null)?.code).toBe('BOX_CLOSED');
  });

  it('tells an act on a failed box the failure and what the device found (ISS-2284 c123)', () => {
    const detail =
      'the emulator on emulator-5554 exited signal: 9 (SIGKILL). Its request goes on as box b2: read that one';
    const fault = actFault('failed', 'read', null, { failure: 'BOX_DEVICE_GONE', detail });
    expect(fault).toEqual({
      code: 'BOX_CLOSED',
      detail: `the box failed BOX_DEVICE_GONE: ${detail}`,
    });
  });
});

describe('an attach (ISS-1322)', () => {
  const here = '6f1d0c3a-1b2c-4d5e-8f90-a1b2c3d4e5f6';
  const browser = {
    state: 'agent' as const,
    mode: 'browser' as const,
    deviceId: here,
    attach: { cdp: 'http://127.0.0.1:41733' },
  };

  it('hands a running browser box to an agent on its device, held by a person or not', () => {
    expect(attachFault(browser, here)).toBeNull();
    expect(attachFault({ ...browser, state: 'person' }, here)).toBeNull();
  });

  it('refuses a caller on another device or on none BOX_ATTACH_REMOTE, naming the act door', () => {
    const elsewhere = attachFault(browser, '0a1d0c3a-1b2c-4d5e-8f90-a1b2c3d4e5f6');
    expect(elsewhere?.code).toBe('BOX_ATTACH_REMOTE');
    expect(elsewhere?.detail).toContain('which no tunnel carries yet');
    expect(elsewhere?.detail).toContain('forge-runner box act');
    expect(attachFault(browser, null)?.detail).toMatch(
      /^the credential you call with is bound to no device/,
    );
  });

  it('hands an android box whose device reported its adb proxy, held or not (ISS-2284)', () => {
    const android = {
      ...browser,
      mode: 'android' as const,
      attach: { adb: 'tcp:127.0.0.1:41801', serial: 'emulator-5556' },
    };
    expect(attachFault(android, here)).toBeNull();
    expect(attachFault({ ...android, state: 'person' }, here)).toBeNull();
    expect(attachFault({ ...android, attach: null }, here)?.detail).toMatch(
      /^the device reported no adb endpoint for this box: its runner predates attach \(ISS-2284\)/,
    );
    expect(attachFault({ ...browser, mode: 'android' }, here)?.code).toBe('BOX_ATTACH_UNAVAILABLE');
  });

  it('hands a desktop box whose device reported its X proxy (ISS-2284)', () => {
    const desktop = { ...browser, mode: 'desktop' as const, attach: { display: '127.0.0.1:200' } };
    expect(attachFault(desktop, here)).toBeNull();
    expect(attachFault({ ...desktop, state: 'person' }, here)).toBeNull();
    expect(attachFault({ ...desktop, attach: null }, here)?.detail).toMatch(
      /^the device reported no X display for this box/,
    );
  });

  it('refuses an ios box BOX_ATTACH_UNAVAILABLE: nothing takes its endpoint back', () => {
    expect(attachFault({ ...browser, mode: 'ios' }, here)?.detail).toMatch(
      /^an ios box's simulator UDID cannot be taken back/,
    );
  });

  it('refuses a box whose device reported no endpoint, and one not running, by name', () => {
    expect(attachFault({ ...browser, attach: null }, here)?.detail).toMatch(/predates attach/);
    expect(attachFault({ ...browser, state: 'opening' }, here)?.code).toBe('BOX_NOT_READY');
    expect(attachFault({ ...browser, state: 'closed' }, here)?.code).toBe('BOX_CLOSED');
  });
});

// @direct-test-of packages/core/src/servers/order-shapes.ts
// ISS-2280: the phone-canonical scripts and the gwork inventory bot refuse by name as a set_command.
// An exec of the same words is admitted by no list (ISS-2338) and waits for a person when it can write.
import { describe, expect, it } from 'vitest';
import { orderParamsFault } from './order-shapes.js';

const k8s = (action: string, params: Record<string, unknown>) =>
  orderParamsFault('k8s', action, params);
const W = 'deployment/api';

describe('the phone and gwork client rows', () => {
  const cmd = (command: unknown) => k8s('set_command', { target: W, command });
  const exec = (command: unknown) => k8s('exec', { target: W, command });
  const DRY = ['node', 'dist/scripts/phone-canonical-dry-run.js'];
  const APPLY = ['node', 'dist/scripts/phone-canonical-apply.js'];
  const BOT = '/usr/local/bin/gwork-inventory-bot';
  const UUID = '0b8f3c1e-5d2a-4c6e-9a47-1f2e3d4c5b6a';

  it('refuses by name a malformed value, an unknown option, an extra positional and an injection on the phone and gwork rows', () => {
    const bad: string[][] = [
      [...DRY, '--out', 'relative.json'],
      [...DRY, '--out', '/tmp/../etc/x'],
      [...DRY, '--tenant', 'a;b'],
      [...DRY, '--country', '$(x)'],
      [...DRY, '--tenant', '`x`'],
      [...DRY, '--tenant', 'a\nb'],
      [...DRY, '--bogus'],
      [...DRY, 'extra'],
      [...APPLY, '--digest', 'zz'],
      [...APPLY, '--digest', 'abcdef12; rm -x'],
      [...APPLY, '--approved-counts', 'a=b'],
      [...APPLY, '--confirm=yes'],
      [...APPLY, '--force'],
      [...APPLY, 'extra'],
      [BOT, 'allowlist-add', '--group', 'plain', '--name', 'n', '--by', 'u'],
      [BOT, 'allowlist-add', '--group', 'feed:a', '--name', 'x; rm -x', '--by', 'u'],
      [BOT, 'allowlist-add', '--group', 'feed:a', '--name', '$(x)', '--by', 'u'],
      [BOT, 'allowlist-add', '--group', 'feed:a', '--name', '`x`', '--by', 'u'],
      [BOT, 'allowlist-add', '--group', 'feed:a', '--name', 'a\nb', '--by', 'u'],
      [BOT, 'allowlist-add', '--group', 'feed:a', '--name', 'n', '--by', 'u', '--x'],
      [BOT, 'group-link', '--group', 'feed:a', '--building', 'not-a-uuid', '--by', 'u'],
      [BOT, 'group-link', '--group', 'feed:a', '--building', UUID, '--by', 'u', 'extra'],
      [BOT, 'version', 'extra'],
      [BOT, 'reprocess-no-name', '--dry-run=1'],
      [BOT, 'delete-all'],
      ['/usr/local/bin/other', 'version'],
    ];
    for (const argv of bad) {
      expect(cmd(argv)?.code, argv.join(' ')).toBe('SERVER_COMMAND_PARAM_SHAPE');
      expect(exec(argv), argv.join(' ')).toBeNull();
    }
    expect(cmd([BOT, 'delete-all'])?.detail).toContain('subcommand is not listed');
    expect(cmd([...DRY, '--tenant', 'a;b'])?.detail).toContain('--tenant');
  });

  const JOINED = ['node', 'dist/scripts/phone-joined-count.js'];

  it('lists phone-joined-count with no option, --tenant <slug> and -h alone', () => {
    for (const argv of [
      JOINED,
      [...JOINED, '--tenant', 'sid-growth'],
      [...JOINED, '--tenant=a1'],
      [...JOINED, '-h'],
    ]) {
      for (const run of [cmd, exec]) expect(run(argv), argv.join(' ')).toBeNull();
    }
  });

  it('refuses by name any other flag and an invalid slug on phone-joined-count', () => {
    const bad: string[][] = [
      [...JOINED, '--bogus'],
      [...JOINED, '--country', 'VN'],
      [...JOINED, '--tenant', 'Sid'],
      [...JOINED, '--tenant', 'a_b'],
      [...JOINED, '--tenant', 'a'.repeat(65)],
      [...JOINED, '--tenant', 'a;b'],
      [...JOINED, '--tenant', '$(x)'],
    ];
    for (const argv of bad) {
      expect(cmd(argv)?.code, argv.join(' ')).toBe('SERVER_COMMAND_PARAM_SHAPE');
    }
    expect(cmd([...JOINED, '--tenant', 'Sid'])?.detail).toContain('--tenant');
  });
});

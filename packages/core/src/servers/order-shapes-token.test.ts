// @direct-test-of packages/core/src/servers/order-shapes.ts
// ISS-2159: a refused note names the token that tripped it, and masks one shaped like a credential.
import { describe, expect, it } from 'vitest';
import { proseFault } from './order-shapes.js';

describe('a refused note names its token (ISS-2159)', () => {
  it('names the token that tripped the refusal, masks a credential-shaped one, and takes migrate:status, a version and a semicolon (ISS-2159)', () => {
    for (const note of [
      'ran migrate:status before the roll',
      'upgrade to 0.13.0 after the check',
      'checked logs; then approved the restart',
      'restart v1.2 after migrate:status; approved',
    ]) {
      expect(proseFault(note, '/note'), note).toBeNull();
    }
    expect(proseFault('restart after the roll **now**', '/note')?.detail).toContain('“**now**”');
    const masked = proseFault('db password is Secret123', '/note')?.detail ?? '';
    expect(masked).toContain('the token “Se…” (9 characters, masked) reads as a value');
    expect(masked).not.toContain('Secret123');
    expect(proseFault('PGPASSWORD=Secret123 ran it', '/note')?.detail).not.toContain('PGPASSWORD');
    expect(proseFault('restart', '/note')?.detail).toContain('it has 1 word');
  });
});

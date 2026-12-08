// @direct-test-of packages/core/src/messaging/doors.ts
// @direct-test-of packages/core/src/messaging/cells.ts
// @direct-test-of packages/core/src/messaging/audiences.ts
import { describe, expect, it } from 'vitest';
import { doorPolicy } from './doors.js';
import { screenAtDoor } from './screen.js';

// ISS-1678 BC-6: the room-session door's only rule is the secret scrub. A planted secret goes red
// naming it; what the other room doors refuse (a box path, a status word, a code fence) passes.
describe('the room-session-reply door', () => {
  it('refuses a secret, naming no-redacted-secret', () => {
    const verdict = screenAtDoor('room-session-reply', ['The key is api key: abc123']);
    expect(verdict.ok).toBe(false);
    expect(!verdict.ok && verdict.refusals.map((r) => r.rule)).toEqual(['no-redacted-secret']);
  });

  it('passes what the other doors refuse: a box path, a raw status, a fenced block', () => {
    for (const text of [
      'It is in /home/dev/checkout/src/app.ts on the box.',
      'The item is in_progress and needs_info.',
      'Run ```pnpm test``` and tell me.',
    ]) {
      expect(screenAtDoor('room-session-reply', [text]).ok, text).toBe(true);
    }
    // the contrast: the users' door refuses the same words
    expect(screenAtDoor('support-reply', ['The item is in_progress and needs_info.']).ok).toBe(
      false,
    );
  });

  it('is a refusing door whose one rule is the secret scrub', () => {
    expect(doorPolicy('room-session-reply')).toMatchObject({
      ending: 'refusal',
      cell: 'room-session:chat',
    });
  });
});

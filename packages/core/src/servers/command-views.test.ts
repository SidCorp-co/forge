// ISS-2095 c2: a command whose machine reported no `before` shows core's reason, and only core's.

import { describe, expect, it } from 'vitest';
import { beforeUnread, shownBefore } from './command-views.js';

describe("a command's before the machine did not report", () => {
  const ctx = { kind: 'coolify', action: 'restart', field: 'before' };

  it("shows core's own reason for this action, and withholds any other unread text", () => {
    expect(shownBefore(beforeUnread('restart'), ctx)).toEqual(beforeUnread('restart'));
    expect(shownBefore({ unread: 'token=abc123 was here' }, ctx)).not.toEqual({
      unread: 'token=abc123 was here',
    });
    expect(shownBefore(beforeUnread('deploy'), ctx)).not.toEqual(beforeUnread('deploy'));
  });
});

// @direct-test-of packages/core/src/support/permission-talk.ts
import { describe, expect, it } from 'vitest';
import { needDoorOf, permissionTalkIn } from './permission-talk.js';

describe('FB-1743: the door a permission refusal names is one the poster may call', () => {
  it('names technical-needs to a master answering a check, and support.technical only to a room session', () => {
    expect(permissionTalkIn('Em đang chờ anh cấp quyền đọc log.')).not.toBeNull(); // i18n-allow: gwork's own words (FB-1743)
    expect(needDoorOf('check_result', 'master')).toContain('/support/technical-needs');
    expect(needDoorOf('master_post')).toContain('/support/technical-needs');
    expect(needDoorOf('check_result')).toContain('support.technical');
  });
});

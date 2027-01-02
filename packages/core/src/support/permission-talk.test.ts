// @direct-test-of packages/core/src/support/permission-talk.ts
import { describe, expect, it } from 'vitest';
import { needDoorOf, permissionTalkIn, posterOf } from './permission-talk.js';

describe('FB-1743: the door a permission refusal names is one the poster may call', () => {
  it('names technical-needs to a master answering a check, and support.technical only to a room session', () => {
    expect(permissionTalkIn('Em đang chờ anh cấp quyền đọc log.')).not.toBeNull(); // i18n-allow: gwork's own words (FB-1743)
    expect(needDoorOf('check_result', 'master')).toContain('/support/technical-needs');
    expect(needDoorOf('master_post')).toContain('/support/technical-needs');
    expect(needDoorOf('check_result')).toContain('support.technical');
  });
});

describe('ISS-2433 c3: a check answer and its edit are read as one poster', () => {
  it('reads a master post and its edit as the master, whoever screens it', () => {
    expect(permissionTalkIn('em chưa có quyền quản trị')).toBe('em chưa có quyền'); // i18n-allow: FB-1942's words
    expect(posterOf('master_post')).toBe('master');
    expect(posterOf('check_result', 'master')).toBe('master');
    expect(posterOf('check_result')).toBe('session');
  });
});

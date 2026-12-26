/**
 * ISS-1458 (FB-856) — plain talk about the password-reset feature is not a secret: a prose label
 * followed by a word of letters leaves the scrub unchanged, so the rule no longer refuses it; a
 * value after the label still does.
 */
import { describe, expect, it } from 'vitest';
import { NO_REDACTED_SECRET } from './text-rules.js';

const refused = (text: string): boolean => NO_REDACTED_SECRET.check(text, {} as never).length > 0;

describe('NO_REDACTED_SECRET and a prose label', () => {
  it.each([
    'Chức năng quên mật khẩu: lỗi ở bước gửi email', // i18n-allow: Vietnamese prose under test
    'Luồng đặt lại mật khẩu = chưa chạy', // i18n-allow: Vietnamese prose under test
    'password reset: failing at the email step',
    'API key: missing in the config',
  ])('does not refuse %s', (text) => {
    expect(refused(text)).toBe(false);
  });

  const values = [
    'mật khẩu: Abc12345!', // i18n-allow: the Vietnamese label under test
    'mat khau: s3cret',
    'api key: abc123',
  ];
  it.each(values)('still refuses %s', (text) => {
    expect(refused(text)).toBe(true);
  });
});

// ISS-2212 (ISS-2289 c34-c36): a placeholder naming identifiers carries no value and is accepted; a
// real credential is still refused, and the refusal names the kind of span, never its value
describe('NO_REDACTED_SECRET and a placeholder', () => {
  const whyOf = (text: string) => NO_REDACTED_SECRET.check(text, {} as never)[0]?.why ?? null;

  it.each([
    'Send Authorization: Basic base64(device_key:device_secret) with each call.',
    'The header is Authorization: Bearer <device token>, read from the box.',
  ])('accepts the placeholder in %s', (text) => {
    expect(whyOf(text)).toBeNull();
  });

  it.each([
    ['Authorization: Basic ZGV2aWNlOnMzY3JldDEyMw==', "a credential header's value"],
    ['use Bearer ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8', 'a bearer token'],
    ['Authorization: Basic base64(Key1:Secret9)', "a credential header's value"],
  ])('still refuses %s, naming the kind of span', (text, kind) => {
    const why = whyOf(text);
    expect(why).toContain(`text carries ${kind}`);
    expect(why).toContain('describe it in words');
    expect(why).not.toContain('ZGV2');
  });
});

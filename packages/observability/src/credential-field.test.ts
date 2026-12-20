// A field a secret is named by (`api_key`, `password`, `token`) is a secret only where its value has
// a credential's shape, as a bearer token is told from prose (ISS-439): adminhub-fe ISS-16's verdict
// reason said "api_key: head" — the header a request carries the key in — and was refused
// VERDICT_SECRET, because every screen that refuses a secret asks this scrubber.

import { describe, expect, it } from 'vitest';
import { FILTERED } from './secret-patterns.js';
import { scrubLogText } from './secret-scrub.js';
import { containsSecret, secretSpans } from './secret-spans.js';

describe('a credential field is told from prose by its value', () => {
  it.each([
    'the request sends api_key: head, and the server reads it there',
    'apiKey: missing',
    'password: required',
    'token = none',
    'secret: not-set',
    'the secret key: required',
    'api key: missing',
    'mật khẩu: required', // i18n-allow: the label under test, followed by prose
  ])('admits a field followed by an ordinary word: %s', (text) => {
    expect(scrubLogText(text)).toBe(text);
    expect(containsSecret(text)).toBe(false);
  });

  it.each([
    ['a digit', 'password: hunter2', `password: ${FILTERED}`],
    ['a capital after a small letter', 'api_key: abcDefGhij', `api_key: ${FILTERED}`],
    ['a character outside a word', 'token=a.b.c', `token=${FILTERED}`],
    ['24 characters', `secret: ${'q'.repeat(24)}`, `secret: ${FILTERED}`],
    ['a JSON field', '{"apiKey":"k3y-value"}', `{"apiKey":"${FILTERED}"}`],
    // ISS-1326's builder: the label is two words, then the value
    ['a two-word secret key label', 'secret key: 3f9a8c1d2e4b5a69', `secret key: ${FILTERED}`],
    ['a secret_key label', 'SECRET_KEY: 3f9a8c1d2e4b5a69', `SECRET_KEY: ${FILTERED}`],
    ['a secretKey JSON field', '{"secretKey":"3f9a8c1d2e4b"}', `{"secretKey":"${FILTERED}"}`],
    ['a two-word api key label', 'the api key = 3f9a8c1d2e4b5a69', `the api key = ${FILTERED}`],
    // ISS-1353: a room stored a password written under the Vietnamese label as it was written
    ['a Vietnamese password label', 'Mật khẩu: Fake-Pass-77', `Mật khẩu: ${FILTERED}`], // i18n-allow: the label under test
    ['the label without its marks', 'mat khau = fakepass77', `mat khau = ${FILTERED}`],
  ])('refuses a value with %s', (_shape, text, scrubbed) => {
    expect(scrubLogText(text)).toBe(scrubbed);
    expect(containsSecret(text)).toBe(true);
    expect(secretSpans(text).map((s) => s.shape)).toContain('credential field');
  });
});

// ISS-572 (FB-153): a credential label followed by a count reads as prose. A count is one to three
// digits; four or more is a PIN's length and stays a credential, as a mixed or symbol value does.
describe('a count after a credential label is prose', () => {
  it.each([
    'no token: 4 failures',
    '3 tests failed, token: 2 left',
    'secret: 12 rows',
    'password: 999 attempts',
    '{"token": 7}',
  ])('admits a label followed by a count: %s', (text) => {
    expect(scrubLogText(text)).toBe(text);
    expect(containsSecret(text)).toBe(false);
  });

  it.each([
    ['a word with a digit', 'password: hunter2', `password: ${FILTERED}`],
    ['a PIN-length number', 'pin token: 4821', `pin token: ${FILTERED}`],
    ['a long number', 'secret: 90417263', `secret: ${FILTERED}`],
    ['a digit glued to a letter', 'token: 4a', `token: ${FILTERED}`],
    ['a signed number', 'password: -12', `password: ${FILTERED}`],
    ['a mixed-case value', 'api_key: zQ8kWx', `api_key: ${FILTERED}`],
    ['a symbol value', 'token: 12.5', `token: ${FILTERED}`],
  ])('still refuses %s', (_shape, text, scrubbed) => {
    expect(scrubLogText(text)).toBe(scrubbed);
    expect(containsSecret(text)).toBe(true);
  });

  it('reads a label with its value cut off by the count rule too', () => {
    expect(containsSecret('password: 3 tries left')).toBe(false);
    expect(containsSecret('password: 3141')).toBe(true);
  });
});

// ISS-572 round 2 (judge K142, verdict e7d13e96): the count or word may close a sentence, a clause or
// a bracket. The marks that close it are prose and never part of the value, so a count still reads
// as a count; a value in a credential's shape is still a credential, and its closing bracket stays.
describe('a value that closes a sentence or a bracket', () => {
  it.each([
    'Three runs ended with no token: 4.',
    'no token: 4;',
    '(no token: 4)',
    '[no token: 4]',
    'no token: 4!',
    'no token: 4?',
    'no token: 4:',
    'secret: 12.',
    'The suite ran (no token: 4) and passed.',
    'it ended (secret: 12).',
    'password: required.',
    '(password: required)',
    'the field reads token: none;',
  ])('admits a count or a word followed by its closing marks: %s', (text) => {
    expect(scrubLogText(text)).toBe(text);
    expect(containsSecret(text)).toBe(false);
    expect(secretSpans(text)).toEqual([]);
  });

  it.each([
    ['a word with a digit and a full stop', 'password: hunter2.', `password: ${FILTERED}.`],
    ['a PIN-length number and a full stop', 'token: 4821.', `token: ${FILTERED}.`],
    ['a dotted number and a full stop', 'token: 1.5.', `token: ${FILTERED}.`],
    ['a signed number and a semicolon', 'token: -5;', `token: ${FILTERED};`],
    ['a mixed-case value and a full stop', 'api_key: zQ8kWx.', `api_key: ${FILTERED}.`],
    ['a symbol value and a full stop', 'secret: fake$val.', `secret: ${FILTERED}.`],
    ['a value, a semicolon and more prose', 'token: 4821; then retry', `token: ${FILTERED}; then retry`],
    ['a value, a bang and a full stop', 'password: Welcome!.', `password: ${FILTERED}.`],
    ['a word ending in a bang', 'password: Welcome!', `password: ${FILTERED}`],
    ['a word ending in a question mark', 'secret: whatever?', `secret: ${FILTERED}`],
    ['a value in a bracket', '(token: hunter2)', `(token: ${FILTERED})`],
    ['a value in a bracket ending a sentence', 'sent (password: hunter2).', `sent (password: ${FILTERED}).`],
    ['a PIN-length number in a square bracket', '[token: 4821]', `[token: ${FILTERED}]`],
  ])('still refuses %s, keeping the marks that close the sentence or a bracket', (_shape, text, scrubbed) => {
    expect(scrubLogText(text)).toBe(scrubbed);
    expect(containsSecret(text)).toBe(true);
    expect(secretSpans(text).map((s) => s.shape)).toContain('credential field');
  });

  it('scrubs a value of closing marks alone whole, and names it as the span', () => {
    const text = '(no token: )';
    expect(scrubLogText(text)).toBe(`(no token: ${FILTERED}`);
    expect(secretSpans(text).map((s) => text.slice(s.start, s.end))).toEqual([')']);
  });

  it('names the span without its closing bracket, where the scrubber replaced it', () => {
    const text = '(token: hunter2)';
    const [span] = secretSpans(text);
    expect(text.slice(span?.start, span?.end)).toBe('hunter2');
  });

  // ISS-757 (judge K149 on ISS-572): the full stop or semicolon after a value is the sentence's.
  it.each([
    ['password: hunter2.', 'hunter2'],
    ['token: 4821;', '4821'],
    ['password: Welcome!.', 'Welcome!'],
  ])('names the span of %s without the marks the scrubber keeps', (text, value) => {
    const span = secretSpans(text).find((s) => s.shape === 'credential field');
    expect(text.slice(span?.start, span?.end)).toBe(value);
  });
});

describe('scrubbing a value that closes a bracket twice', () => {
  it.each([
    '(token: hunter2)',
    'sent (password: hunter2).',
    `token=${FILTERED}`,
    'token: a[b]',
    'password: hunter2.',
    'token: 4821;',
  ])(
    'changes nothing the second time: %s',
    (text) => {
      const once = scrubLogText(text);
      expect(scrubLogText(once)).toBe(once);
    },
  );
});

// ISS-1458 (FB-856): a prose label (`mật khẩu`, `api key`) followed by a plain word of letters, marks
// included, is a sentence about the feature, not a credential. A digit, a symbol, camelCase or 24+
// characters after it is still one.
describe('a prose label followed by a plain word is prose', () => {
  it.each([
    'Chức năng quên mật khẩu: lỗi ở bước gửi email', // i18n-allow: Vietnamese prose under test
    'Luồng đặt lại mật khẩu = chưa chạy', // i18n-allow: Vietnamese prose under test
    'password reset: failing at the email step',
    'API key: missing in the config',
    'mat khau: chua chay', // i18n-allow: the label without its marks, then a word
  ])('leaves the line unchanged: %s', (text) => {
    expect(scrubLogText(text)).toBe(text);
    expect(containsSecret(text)).toBe(false);
  });

  it.each([
    ['Vietnamese label, digit and symbol', 'mật khẩu: Abc12345!', `mật khẩu: ${FILTERED}`], // i18n-allow: label under test
    ['unmarked label, digit', 'mat khau: s3cret', `mat khau: ${FILTERED}`],
    ['api key, digit', 'api key: abc123', `api key: ${FILTERED}`],
    ['secret key, hex', 'secret key: 3f9a8c1d2e4b5a69', `secret key: ${FILTERED}`],
    ['camelCase after a Vietnamese label', 'mật khẩu: hunterTwo', `mật khẩu: ${FILTERED}`], // i18n-allow: label under test
    ['24 letters after a label', `api key: ${'q'.repeat(24)}`, `api key: ${FILTERED}`],
  ])('still refuses %s', (_shape, text, scrubbed) => {
    expect(scrubLogText(text)).toBe(scrubbed);
    expect(containsSecret(text)).toBe(true);
  });

  it('keeps the ASCII-only word test on a structured key', () => {
    expect(scrubLogText('{"password": "lỗi"}')).toBe(`{"password": "${FILTERED}"}`); // i18n-allow: a non-ASCII word under a quoted body key
    // ISS-1740: written bare in prose, the same word is what a person said about the password
    expect(scrubLogText('password: lỗi')).toBe('password: lỗi'); // i18n-allow: a non-ASCII word after a bare password label
  });
});

// ISS-1851: plain talk about a token, a bold `**Token:**` label or a Vietnamese word after one, is
// not a credential, and a token's shape still is.
describe('prose about a token is prose', () => {
  it.each([
    '**Token:** Coolify không có token theo từng app', // i18n-allow: Vietnamese prose under test
    'Coolify token: chưa cấp', // i18n-allow: Vietnamese prose under test
    '- token: *không*', // i18n-allow: Vietnamese prose under test
    'Token: `deploy`',
  ])('leaves the line unchanged: %s', (text) => {
    expect(scrubLogText(text)).toBe(text);
    expect(containsSecret(text)).toBe(false);
  });

  it.each([
    ['hex after a bold label', '**Token:** 3f9a8c1d2e4b5a69', `**Token:** ${FILTERED}`],
    ['a digit inside backticks', 'token: `abc123`', `token: ${FILTERED}`],
    ['camelCase after a token label', 'token: chưaCấp', `token: ${FILTERED}`], // i18n-allow: label under test
    ['a quoted password key keeps the ASCII test', '"password": "lỗi"', `"password": "${FILTERED}"`], // i18n-allow: a non-ASCII word under a quoted body key
  ])('still refuses %s', (_shape, text, scrubbed) => {
    expect(scrubLogText(text)).toBe(scrubbed);
    expect(containsSecret(text)).toBe(true);
  });
});

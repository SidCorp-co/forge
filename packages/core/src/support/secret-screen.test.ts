// ISS-1353: account credentials written in chat, read before the room keeps a message. Every value
// here is an obvious fake planted for the test.
import { FILTERED } from '@forge/observability';
import { describe, expect, it } from 'vitest';
import { keepScreened, proposalOf } from './secret-keep.js';
import { maskOf } from './secret-material.js';
import { filteredValues, screenAlone, scrubChatCredentials } from './secret-screen.js';

const PASS = 'Fake-Pass-0042';
// an obvious fake in a production token's shape, built here so no literal token sits in the tree
const TOKEN = ['fake', 'session', 'Zq8vN3pL5tR2wX7y'].join('-');

describe('a password under a short chat label', () => {
  it.each([
    [`mk: ${PASS}`, `mk: ${FILTERED}`],
    [`MK ${PASS}`, `MK ${PASS}`],
    [`pass = ${PASS}`, `pass = ${FILTERED}`],
    [`pw: 82731945`, `pw: ${FILTERED}`],
    [`mật khẩu là ${PASS}`, `mật khẩu là ${FILTERED}`], // i18n-allow: the label under test
    [`mật mã: ${PASS}`, `mật mã: ${FILTERED}`], // i18n-allow: the label under test, ending in a letter outside ASCII
    [`MẬT MÃ là ${PASS}`, `MẬT MÃ là ${FILTERED}`], // i18n-allow: the label under test, capitals
    [`mat ma: ${PASS}`, `mat ma: ${FILTERED}`],
    [`the password is ${PASS}.`, `the password is ${FILTERED}.`],
    [`(mk: ${PASS})`, `(mk: ${FILTERED})`],
  ])('filters the value of %s', (text, kept) => {
    expect(scrubChatCredentials(text, false)).toBe(kept);
  });

  it.each([
    'pass: required',
    'mk: ok',
    'pw: 3 tries left',
    'mật khẩu là gì vậy?', // i18n-allow: "what is the password?", prose
    'passport: issued',
    'mật mãi: 12345678', // i18n-allow: a longer word the label starts, never the label
    'tmk: 12345678',
    'the build will pass: 12 tests',
  ])('keeps prose as written: %s', (text) => {
    expect(scrubChatCredentials(text, false)).toBe(text);
  });
});

describe('an email or user name paired with a password', () => {
  it.each([
    [`tester@example.test / ${PASS}`, `tester@example.test / ${FILTERED}`],
    [`tester@example.test ${PASS}`, `tester@example.test ${FILTERED}`],
    [`tester@example.test\n${PASS}`, `tester@example.test\n${FILTERED}`],
    [`user: qa-admin | ${PASS}`, `user: qa-admin | ${FILTERED}`],
    [`tài khoản: qa-admin ${PASS}`, `tài khoản: qa-admin ${FILTERED}`], // i18n-allow: "account:", the label under test
  ])('filters the password where the thread asks for a login: %s', (text, kept) => {
    expect(scrubChatCredentials(text, true)).toBe(kept);
  });

  it('keeps the pair as written where nothing asks for a login', () => {
    const text = `tester@example.test ${PASS}`;
    expect(scrubChatCredentials(text, false)).toBe(text);
  });

  it.each([
    'write to tester@example.test',
    'tester@example.test thanks',
    'tester@example.test, other@example.test',
    'tester@example.test https://example.test/login',
  ])('keeps an email with no password beside it: %s', (text) => {
    expect(scrubChatCredentials(text, true)).toBe(text);
  });

  it('reads a message that asks for the login itself, and leaves a labelled pair scrubbed once', () => {
    expect(screenAlone(`Login cho test: tester@example.test / ${PASS}`)).toMatchObject({
      text: `Login cho test: tester@example.test / ${FILTERED}`,
      secret: true,
    });
    expect(screenAlone(`email: tester@example.test, password: ${PASS}`)).toMatchObject({
      text: `email: tester@example.test, password: ${FILTERED}`,
      secret: true,
    });
    expect(screenAlone('my email is tester@example.test')).toEqual({
      text: 'my email is tester@example.test',
      secret: false,
      values: [],
    });
  });
});

describe('ISS-1372: each filtered value, read back for the vault, and the name it is proposed under', () => {
  it('reads every value a screened message filtered, in order, and nothing else', () => {
    const text = `token: ${TOKEN}\npassword: ${PASS}. thanks`;
    const kept = screenAlone(text);
    expect(kept.secret).toBe(true);
    expect(kept.values).toEqual([TOKEN, PASS]);
    expect(kept.text).not.toContain(TOKEN);
    expect(screenAlone('my email is tester@example.test').values).toEqual([]);
  });

  // cleanup 10c8cdf9 (debt c586c81f): every read-back value lost a closing `.`, `)` or `]`, so
  // `P@ss(w0rd)` was kept as `P@ss(w0rd`; the sentence's marks now stay in the text, outside the value
  it.each([
    ['password: P@ss(w0rd)', 'P@ss(w0rd)'],
    ['mk: [Fake-Pass-0042]', '[Fake-Pass-0042]'],
    [`password: ${PASS}!`, `${PASS}!`],
    [`the password is ${PASS}.`, PASS],
    [`(mk: ${PASS})`, PASS],
    ['mk: P@ss(w0rd)).', 'P@ss(w0rd)'],
    [`token: ${TOKEN}.`, TOKEN],
  ])('keeps %s as %s, exactly the run the screen filtered', (text, value) => {
    const kept = screenAlone(text);
    expect(kept).toMatchObject({ secret: true, values: [value] });
    expect(kept.text.split(FILTERED).join(value)).toBe(text);
  });

  it('reads nothing where the kept text does not line up with the original', () => {
    expect(filteredValues('something else entirely', `token: ${FILTERED}`)).toEqual([]);
    expect(filteredValues('no secret here', 'no secret here')).toEqual([]);
  });

  // cleanup 10c8cdf9 (debt cabd6afd): a value read back from no run was dropped with nothing kept,
  // and the note then blamed a missing vault key; each is now named as not kept, and why
  it('names each value it could not read back as not kept, and keeps nothing', async () => {
    const held = await keepScreened(
      {} as Parameters<typeof keepScreened>[0],
      { id: 'm-1', userId: 'u-1' },
      { text: `token: ${FILTERED}\npassword: ${FILTERED}`, secret: true, values: [] },
      'chat.example.test',
    );
    expect(held).toEqual({
      text: `token: ${FILTERED}\npassword: ${FILTERED}`,
      kept: [],
      missed: [
        { index: 0, label: 'token', why: 'unreadable' },
        { index: 1, label: 'password', why: 'unreadable' },
      ],
    });
  });

  it.each([
    [
      `AdminHub production token: ${FILTERED}`,
      'AdminHub production token',
      'token',
      /^adminhub-production-token$/,
    ],
    [`mk: ${FILTERED}`, 'password', 'password', /^password$/],
    [`mật khẩu là ${FILTERED}`, 'mật khẩu', 'password', /^mat-khau$/], // i18n-allow: the label under test
    [`${FILTERED}`, 'credential', 'credential', /^credential$/],
    [`PGPrints api key = ${FILTERED}`, 'PGPrints api key', 'key', /^pgprints-api-key$/],
  ])('proposes a name and kind from the words before the value: %s', (text, label, kind, slug) => {
    const p = proposalOf(text, 0);
    expect([p.label, p.kind]).toEqual([label, kind]);
    expect(p.slug).toMatch(slug);
  });
});

// ISS-1851: a message that talks about a token holds no credential and is kept as written; a token's
// own value under the same words is still caught.
describe('ISS-1851: prose about a token is not a secret', () => {
  const PROSE = [
    '1. **Token:** Coolify không có token theo từng app. Token có quyền deploy sẽ deploy được cả 84 app trên đó.', // i18n-allow: the Vietnamese prose that was vaulted
    '2. **Token Coolify:** Anh vẫn muốn cấp token thì anh tạo trong Coolify (Keys & Tokens), em không tạo được qua API.', // i18n-allow: the Vietnamese prose that was vaulted
    'Coolify token: chưa cấp, token = không có', // i18n-allow: Vietnamese prose under test
  ].join('\n');

  it('keeps the paragraph as written and vaults nothing', () => {
    expect(screenAlone(PROSE)).toEqual({ text: PROSE, secret: false, values: [] });
  });

  it('still catches a token value, under a bold label too', () => {
    const value = '3f9a8c1d2e4b5a69c0de';
    expect(screenAlone(`**Token:** ${value}`)).toMatchObject({
      text: `**Token:** ${FILTERED}`,
      secret: true,
      values: [value],
    });
    expect(screenAlone(`Coolify token: ${value}`).values).toEqual([value]);
  });
});

// ISS-1740: a message that only names a password, token or key in prose carries no value, so the room
// records it as written and keeps nothing; the value of one under the same words is still kept.
describe('ISS-1740: a word after password or token is prose, not a value', () => {
  it.each([
    'Anh ơi password: đã đổi, token: đã cấp, key: chưa có', // i18n-allow: Vietnamese prose naming a password and a token
    'password: đã đổi rồi anh', // i18n-allow: Vietnamese prose after the English word
    'Password: chưa cấp', // i18n-allow: Vietnamese prose after the English word
    'token: n/a',
    'mật khẩu: không đổi, token: hết hạn', // i18n-allow: Vietnamese prose naming a password and a token
  ])('records %s as written and keeps nothing', (text) => {
    expect(screenAlone(text)).toEqual({ text, secret: false, values: [] });
  });

  it('still keeps a password and a token value written beside the same prose', () => {
    const text = `password: đã đổi, mật khẩu: ${PASS}, token: ${TOKEN}`; // i18n-allow: prose beside real values
    const kept = screenAlone(text);
    expect(kept.secret).toBe(true);
    expect(kept.values).toEqual([PASS, TOKEN]);
    expect(kept.text).toBe(`password: đã đổi, mật khẩu: ${FILTERED}, token: ${FILTERED}`); // i18n-allow: prose beside real values
  });
});

// ISS-2015: a placeholder standing where a credential goes, a secret's name or reference, and a value
// too short to be one are no credential: the message is recorded as written and nothing is kept.
describe('ISS-2015: a placeholder, a secret named by reference and a short value are not credentials', () => {
  it.each([
    // the line vaulted from the Forge-Communicate room on 2026-12-23
    "-H 'Authorization: Bearer <TOKEN>'",
    "curl -X POST 'https://api.example.test/v1/verify' \\\n  -H 'Authorization: Bearer <TOKEN>' \\\n  -d '{\"platform\":\"etsy\"}'",
    `curl -s -H "Authorization: Bearer \${API_TOKEN}" https://api.example.test`,
    'header `Authorization: Bearer {{ access_token }}`, body strict',
    "-H 'Authorization: Bearer xxx'",
    "-H 'Authorization: Bearer ***'",
    "-H 'Authorization: Bearer REDACTED'",
    "-H 'Authorization: Bearer [REDACTED]' -d '{}'",
    'token: <chuỗi Bearer dài 74 ký tự>', // i18n-allow: a placeholder in Vietnamese
    'token: <...>',
    'api_key: sk-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    'password: <your-password>',
    `mk: \${DB_PASS}`,
    'DATABASE_PASSWORD = <PASSWORD>',
    `export API_TOKEN=\${{ secrets.API_TOKEN }}`,
    "curl 'https://api.example.test/v1?token=<TOKEN>' -d '{\"id\":7}'",
    'postgres://app:<password>@db.example.test/app',
    'token: [Secret kept: h-authorization-token-ca41c4]',
    'X-Api-Key: <KEY> goes in every call, 40 a minute',
    'Cookie: <COOKIE>',
    'Authorization: Bearer $API_TOKEN, read from the env',
    'Authorization: Bearer $(gcloud auth print-access-token)',
  ])('records the placeholder in %s as written', (text) => {
    expect(screenAlone(text)).toEqual({ text, secret: false, values: [] });
  });

  it.each([
    'token: ab12',
    'secret: x9',
    "-H 'Authorization: Bearer abc12'",
    "-H 'X-Api-Key: k3y' -H 'Accept: text/html'",
  ])('records a value shorter than a real credential as written: %s', (text) => {
    expect(screenAlone(text)).toEqual({ text, secret: false, values: [] });
  });

  it.each([
    // the two SidGrowth messages of 2026-12-21, and the two shapes met since
    '@babo (1) Đã đặt `signInOrigin = https://growth.example.test` cho `secret://testing/prod-sidcorp-viewer` (PATCH 200).', // i18n-allow: the Vietnamese message that was vaulted
    'tạo hồ sơ kiểm thử prod (chỉ xem, tenant sidcorp) trỏ vào `secret://testing/prod-sidcorp-viewer`, chạy một lần', // i18n-allow: the Vietnamese message that was vaulted
    'đã thêm `signInOrigin` vào `secret:agenfold-qa/login_v2`. Forge tự thử đăng nhập: 200', // i18n-allow: the Vietnamese message that was vaulted
    '- **Quyền ghi secret:** Mình đã cấp `project.admin` cho agent', // i18n-allow: the Vietnamese prose that was vaulted
    'đặt signInOrigin cho secret', // i18n-allow: Vietnamese prose naming a secret
    'sidcorp trỏ vào secret', // i18n-allow: Vietnamese prose naming a secret
    'It lives in secret:GOOGLE_CLIENT_SECRET, not secret:prod-viewer-account-for-the-room.',
    'the value is at secret://kept/h-authorization-token-ca41c4',
    'run /gwapi-token --email bot@example.test --days 365',
  ])('records a secret only named as written, its name readable: %s', (text) => {
    expect(screenAlone(text)).toEqual({ text, secret: false, values: [] });
  });

  it('still keeps a real token, alone in the same line and beside a placeholder', () => {
    const real = screenAlone(`-H 'Authorization: Bearer ${TOKEN}'`);
    expect(real.secret).toBe(true);
    expect(real.values.join(' ')).toContain(TOKEN);
    expect(real.text).not.toContain(TOKEN);

    const beside = screenAlone(
      `-H 'Authorization: Bearer <TOKEN>' -H 'X-Api-Key: ${TOKEN}'\ntoken: ${TOKEN}\nmk: <PASS>`,
    );
    expect(beside.text).toBe(
      `-H 'Authorization: Bearer <TOKEN>' -H 'X-Api-Key: ${FILTERED}\ntoken: ${FILTERED}\nmk: <PASS>`,
    );
    expect(beside.values).toEqual([`${TOKEN}'`, TOKEN]);
  });

  it.each([
    ['a token said after its placeholder', `Authorization: Bearer <TOKEN> ${TOKEN}`, TOKEN],
    ['a real value inside angle brackets', `token: <${TOKEN}>`, TOKEN],
    ['a password inside angle brackets', `mk: <${PASS}>`, PASS],
    ['a value glued to a placeholder', `password: <x>${PASS}`, PASS],
    ['a value attached to the word secret', `secret:${TOKEN}`, TOKEN],
    ['a hex value attached to the word secret', 'secret:a1b2c3d4e5f60718', 'a1b2c3d4e5f60718'],
    ['a pin under a password label', 'mk: 4821', '4821'],
    ['a tagged value', `<b>Bearer ${TOKEN}</b>`, TOKEN],
    ['the password of an address in angle brackets', `login: <qa@example.test> ${PASS}`, PASS],
    ['a password opening with a dollar sign', 'mk: $ecretword', '$ecretword'],
    ['a value under a label after the word secret', `secret:password: ${PASS}`, PASS],
    ['a value glued by a symbol to a mask', `Authorization: Bearer ***$${PASS}`, PASS],
    ['a cookie after a placeholder', `Cookie: <A>; sid=${TOKEN}`, TOKEN],
    ['a value beside the marks of an ellipsis', `password: ...${PASS}`, PASS],
    ['a default inside a shell variable', `token: \${API_TOKEN:-${TOKEN}}`, TOKEN],
  ])('still keeps %s', (_what, text, value) => {
    const kept = screenAlone(text);
    expect(kept.secret).toBe(true);
    expect(kept.values.join(' ')).toContain(value);
    expect(kept.text).not.toContain(value);
  });
});

describe('ISS-2015: what was captured, masked by length and shape', () => {
  it.each([
    [TOKEN, '••••••••••••… (29 characters, one run of letters, digits and marks)'],
    ['4821', '•••• (4 characters, one run of digits alone)'],
    ['mình', '•••• (4 characters, one run of letters alone)'], // i18n-allow: a prose word under test
    ["Bearer <TOKEN>'", "•••••• <•••••>' (15 characters, 2 runs of letters and marks)"],
  ])('masks %s as %s', (value, mask) => {
    expect(maskOf(value)).toBe(mask);
  });

  it('shows no character of a value but the brackets around it', () => {
    expect(maskOf(`Bearer ${TOKEN} ${PASS}`)).not.toMatch(/Bearer|fake|Fake|Pass|0042|Zq8/);
  });
});

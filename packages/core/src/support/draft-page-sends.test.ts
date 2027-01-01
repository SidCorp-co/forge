// @direct-test-of packages/core/src/support/draft-page-sends.ts
// @direct-test-of packages/core/src/support/draft-check.ts
// ISS-2413 c6 (FB-1912): the draft check flags a post that sends the owner to a page to enter or approve
// what an agent could carry on his word, planted with the orvio master's ask of 2027-01-01 08:39Z.

import { describe, expect, it } from 'vitest';
import { draftFacts } from './draft-check.js';
import { pageSendsIn } from './draft-page-sends.js';

const SENDS = [
  'Please approve the 3 drafted writes on the approvals page.',
  'Anh vào trang Approvals duyệt giúp em 3 thay đổi đã soạn nhé.', // i18n-allow: a planted Vietnamese post
  'Anh mở link này và nhập mật khẩu tài khoản chủ shop giúp em: https://forge.example.test/secrets/abc', // i18n-allow: a planted Vietnamese post
  "Open the testing profile page and enter the shop owner's password there.",
];

const KEPT = [
  'Em đã tạo tài khoản chủ shop và đăng nhập được, trang đơn hàng hiện đúng.', // i18n-allow: a planted Vietnamese post
  'The order page now shows the refund button.',
  'Anh duyệt bản phát hành này không?\n1) Duyệt\n2) Giữ lại', // i18n-allow: a planted Vietnamese post
  'I opened the page and entered the password to check it signs in.',
];

describe('the draft check names a post that sends the owner to a page (ISS-2413 c6)', () => {
  it('flags each of the four posts that send him to approve or to enter a password', () => {
    for (const post of SENDS) {
      const flags = pageSendsIn(post);
      expect(flags, post).toHaveLength(1);
      expect(flags[0], post).toContain('sends the owner to a page to enter or approve');
      expect(flags[0], post).toContain('support.owner_forge_act');
    }
  });

  it('leaves a report of a page, a question for his word and a first-person account alone', () => {
    for (const post of KEPT) expect(pageSendsIn(post), post).toEqual([]);
  });

  it('is among the draft facts a master and a room agent read', () => {
    const facts = draftFacts({
      text: SENDS[0] ?? '',
      operations: false,
      previous: null,
      now: new Date(),
      roles: [],
      keyPrefixes: [],
    });
    expect(facts.flags.some((f) => f.includes('sends the owner to a page'))).toBe(true);
  });
});

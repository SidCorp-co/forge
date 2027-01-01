// @direct-test-of packages/core/src/support/source-act-claim.ts

import { describe, expect, it } from 'vitest';
import { releasedClaimsIn } from './released-claim.js';

// biome-ignore format: the Vietnamese sentences stay on the one line the language directive covers
const VI = { claims: ['bản sửa đã được triển khai', 'Đã push lên main, tự deploy.', 'Da push len main, tu dong release.'], denials: ['bản sửa chưa được triển khai', 'Đã push lên main, không tự deploy.'], sourceActs: ['Push len main la release luon.', 'Đẩy lên main là lên bản thật luôn.', 'Merge vào main thì production có ngay.', 'Commit len main la phat hanh roi.', 'Đẩy code lên main là phát hành rồi anh.'], honestActs: ['Đã push lên main, chờ duyệt để phát hành.', 'Da push len main, cho anh duyet roi moi release.', 'Đổi cấu hình xong, push lên main, bản thật vẫn chạy bản cũ.'] }; // i18n-allow: the Vietnamese claims and denials being read, ISS-2093 c2's with and without diacritics

describe('an act on the source said to have released the work (ISS-2093 c2)', () => {
  it.each([
    'A push to main is a release.',
    'Pushing to main puts it in production.',
    'The merge to main took it to production.',
    'Pushed to main, which triggers the production deploy.',
    'Merging the PR rolled it out to production.',
    'The commit to main made it a release.',
    'Landing on dev counts as the release.',
    'A merge to main means production has it.',
    ...VI.sourceActs,
  ])('reads %s as a claim', (text) => {
    expect(releasedClaimsIn(text)).toHaveLength(1);
  });

  it.each([
    'Landed on main, waits for its release.',
    'Pushed to main; production still serves 0.84.0.',
    'Merged to main, release pending approval.',
    'Pushed to the release branch and nothing is deployed yet.',
    'Merged the fix for the release script into main.',
    'Merged the production database fix into main.',
    'A push to main is not a release on this project.',
    'Pushed to main, which triggers the production deploy once Roto approves.',
    'Pushed to main, which deploys it to staging.',
    'The push to main started the deploy pipeline that waits for approval.',
    'Landed on main and asked Roto for the release.',
    'Pushed to main, but prod runs 0.84.0.',
    ...VI.honestActs,
  ])('reads no claim in %s', (text) => {
    expect(releasedClaimsIn(text)).toEqual([]);
  });
});

describe('releasedClaimsIn (ISS-2088)', () => {
  it.each([
    'v0.124.0 released',
    'The fix has been released to production.',
    'Judged on staging; the print fix is on production.',
    'It is live now, so check your order.',
    'ISS-1 shipped.',
    'ISS-1 went out in the release today.',
    'Pushed to main; a push releases it automatically.',
    'It was auto-deployed this morning.',
    'Pushing to main releases it.',
    'Every push to main goes straight to production.',
    'I pushed to main; it deploys on push.',
    ...VI.claims,
  ])('reads %s as a claim', (text) => {
    expect(releasedClaimsIn(text)).toHaveLength(1);
  });

  it.each([
    'It landed and is not released yet.',
    'The fix will be released once Roto approves.',
    "It isn't live yet",
    'It is live on staging.',
    'It was deployed to preview this morning.',
    'I have not checked whether it is released.',
    'Landed at 3971924c4 and waiting for its release.',
    'ISS-1 has not shipped.',
    'ISS-1 will be shipped in the next release.',
    'ISS-1 is expected to go out in the release today.',
    'A push will release it once Roto approves.',
    'Order 1042 has shipped to the customer.',
    'A push to main does not go straight to production.',
    'Pushing to main will not release it.',
    'The order shipped yesterday.',
    'The email went out this morning.',
    'Pushed to main; it waits for approval before it is released.',
    ...VI.denials,
  ])('reads no claim in %s', (text) => {
    expect(releasedClaimsIn(text, ['preview'])).toEqual([]);
  });

  it('reads the claim alone where another clause names a different state', () => {
    expect(releasedClaimsIn('ISS-5 is released; ISS-6 is not released yet.')).toEqual([
      'ISS-5 is released',
    ]);
  });
});

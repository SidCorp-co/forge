import { describe, expect, it } from 'vitest';
import { releasedClaimsIn } from './released-claim.js';

describe('releasedClaimsIn (ISS-2088)', () => {
  it.each([
    'v0.124.0 released',
    'The fix has been released to production.',
    'Judged on staging; the print fix is on production.',
    'It is live now, so check your order.',
    'bản sửa đã được triển khai', // i18n-allow: the Vietnamese claim being read
    'ISS-1 shipped.',
    'ISS-1 went out in the release today.',
    'Pushed to main; a push releases it automatically.',
    'It was auto-deployed this morning.',
    'Pushing to main releases it.',
    'Every push to main goes straight to production.',
    'I pushed to main; it deploys on push.',
    'Đã push lên main, tự deploy.', // i18n-allow: the Vietnamese claim being read
    'Da push len main, tu dong release.', // i18n-allow: the Vietnamese claim without its marks
  ])('reads %s as a claim', (text) => {
    expect(releasedClaimsIn(text)).toHaveLength(1);
  });

  it.each([
    'It landed and is not released yet.',
    'The fix will be released once Roto approves.',
    "It isn't live yet",
    'It is live on staging.',
    'It was deployed to preview this morning.',
    'bản sửa chưa được triển khai', // i18n-allow: the Vietnamese denial being read
    'I have not checked whether it is released.',
    'Landed at 3971924c4 and waiting for its release.',
    'ISS-1 has not shipped.',
    'ISS-1 will be shipped in the next release.',
    'ISS-1 is expected to go out in the release today.',
    'A push will release it once Roto approves.',
    'Order 1042 has shipped to the customer.',
    'A push to main does not go straight to production.',
    'Pushing to main will not release it.',
    'Đã push lên main, không tự deploy.', // i18n-allow: the Vietnamese denial being read
    'The order shipped yesterday.',
    'The email went out this morning.',
    'Pushed to main; it waits for approval before it is released.',
  ])('reads no claim in %s', (text) => {
    expect(releasedClaimsIn(text, ['preview'])).toEqual([]);
  });

  it('reads the claim alone where another clause names a different state', () => {
    expect(releasedClaimsIn('ISS-5 is released; ISS-6 is not released yet.')).toEqual([
      'ISS-5 is released',
    ]);
  });
});

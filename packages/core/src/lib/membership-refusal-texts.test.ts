import { describe, expect, it } from 'vitest';
import { mailUnconfigured } from './invitation-mail.js';
import {
  MAIL_NOT_CONFIGURED_TEXT,
  NOT_ORG_MEMBER_TEXT,
  PERSONAL_ORG_IMMUTABLE_MEMBERS_TEXT,
} from './membership-refusal-texts.js';

const MOVE_ROUTE = /PATCH \/api\/projects\/:id \{"orgId"/;

describe('a membership refusal names the way out (ISS-2134)', () => {
  it('NOT_ORG_MEMBER names moving the project or adding the person to the org', () => {
    expect(NOT_ORG_MEMBER_TEXT).toMatch(MOVE_ROUTE);
    expect(NOT_ORG_MEMBER_TEXT).toMatch(/Settings → Org/);
    expect(NOT_ORG_MEMBER_TEXT).toMatch(/add them to the org/);
  });

  it('PERSONAL_ORG_IMMUTABLE names moving the project into a shared org', () => {
    expect(PERSONAL_ORG_IMMUTABLE_MEMBERS_TEXT).toMatch(MOVE_ROUTE);
    expect(PERSONAL_ORG_IMMUTABLE_MEMBERS_TEXT).toMatch(/shared org/);
  });

  it('MAIL_NOT_CONFIGURED names adding directly or moving the project, beside the operator settings', () => {
    expect(MAIL_NOT_CONFIGURED_TEXT).toMatch(/add the person directly/);
    expect(MAIL_NOT_CONFIGURED_TEXT).toMatch(MOVE_ROUTE);
    expect(MAIL_NOT_CONFIGURED_TEXT).toMatch(/SMTP_HOST/);
    expect(mailUnconfigured({ NODE_ENV: 'production' })).toBe(MAIL_NOT_CONFIGURED_TEXT);
  });
});

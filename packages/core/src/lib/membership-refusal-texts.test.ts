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
    expect(NOT_ORG_MEMBER_TEXT).toMatch(/Settings > Advanced > "Move to another organization"/);
    expect(NOT_ORG_MEMBER_TEXT).not.toMatch(/Settings → Org/);
    expect(NOT_ORG_MEMBER_TEXT).toMatch(/add them to the org/);
    // a personal org refuses members (PERSONAL_ORG_IMMUTABLE): the advice must not send anyone there
    expect(NOT_ORG_MEMBER_TEXT).toMatch(/personal org takes no members/);
  });

  it('PERSONAL_ORG_IMMUTABLE names moving the project into a shared org', () => {
    expect(PERSONAL_ORG_IMMUTABLE_MEMBERS_TEXT).toMatch(MOVE_ROUTE);
    expect(PERSONAL_ORG_IMMUTABLE_MEMBERS_TEXT).toMatch(/shared org/);
    expect(PERSONAL_ORG_IMMUTABLE_MEMBERS_TEXT).not.toMatch(/Settings → Org/);
  });

  it('MAIL_NOT_CONFIGURED names adding directly or moving the project, beside the operator settings', () => {
    expect(MAIL_NOT_CONFIGURED_TEXT).toMatch(/add the person directly/);
    expect(MAIL_NOT_CONFIGURED_TEXT).toMatch(MOVE_ROUTE);
    expect(MAIL_NOT_CONFIGURED_TEXT).not.toMatch(/Settings → Org/);
    expect(MAIL_NOT_CONFIGURED_TEXT).toMatch(/SMTP_HOST/);
    expect(mailUnconfigured({ NODE_ENV: 'production' })).toBe(MAIL_NOT_CONFIGURED_TEXT);
  });
});

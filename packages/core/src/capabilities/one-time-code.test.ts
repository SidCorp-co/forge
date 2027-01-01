// @direct-test-of packages/core/src/capabilities/check.ts
// @direct-test-of packages/core/src/capabilities/one-time-code.ts
// ISS-2413 c5 (FB-1910): a one-time code for a non-production test account is the project's to enroll and
// store, planted with gwork's ask (a dev test account with TOTP, owner's choice on gwork question bfcb074b);
// only a production account's code is said to come from the owner.

import { describe, expect, it } from 'vitest';
import { answerOf } from './check.js';
import type { Holdings } from './holdings.js';

const PROJECT = 'd1bb4907-74d9-4228-85ff-76121523af7d';

const GWORK: Holdings = {
  intakeKeys: [],
  accounts: [],
  strayTestSecrets: [],
  secrets: [],
  secretRoutes: {},
  variables: [],
  environments: [
    { name: 'dev', tier: 'development', url: 'https://dev.gwork.test', testing: 'dev' },
    { name: 'prod', tier: 'production', url: 'https://gwork.test', testing: null },
  ],
  boxes: [],
  storeTracks: [],
};

const ENROLL = 'enrolls its own test account';
const OWNER = 'the owner supplies it';

describe('a one-time code on a non-production environment is the project to enroll (ISS-2413 c5)', () => {
  it("answers gwork's ask for a dev test account with TOTP with the enrollment and the master's door", () => {
    for (const want of [
      'a dev test account with TOTP two-step sign-in',
      'a test account with MFA on dev',
      'the 2FA code for the staging login',
    ]) {
      const a = answerOf(PROJECT, want, GWORK, 'master');
      expect(a.say, want).toContain(ENROLL);
      expect(a.say, want).toContain('`totpSeed`');
      expect(a.say, want).toContain(`POST /api/projects/${PROJECT}/variables`);
      expect(a.say, want).toContain('master may write that new secret');
      expect(a.say, want).not.toContain(OWNER);
      expect(a.held, want).toEqual([]);
    }
  });

  it('names the profile of the environment asked, where it has one', () => {
    const a = answerOf(PROJECT, 'a dev test account with TOTP', GWORK, 'master');
    expect(a.say).toContain(`PUT /api/projects/${PROJECT}/testing-profiles/dev`);
  });

  it('sends a room agent to its master for the same enrollment, naming no REST door', () => {
    const a = answerOf(PROJECT, 'a dev test account with TOTP', GWORK, 'room');
    expect(a.say).toContain(ENROLL);
    expect(a.say).toContain('support.ask_master');
    expect(a.say).not.toContain('POST /api/');
  });

  it("still says a production account's one-time code comes from the owner", () => {
    for (const want of [
      'the TOTP code for the production admin login',
      'an MFA code to sign in on prod',
      'the 2FA code for the live site',
    ]) {
      const a = answerOf(PROJECT, want, GWORK, 'master');
      expect(a.say, want).toContain(OWNER);
      expect(a.say, want).not.toContain(ENROLL);
    }
  });

  it('tells both where the ask names no environment', () => {
    const a = answerOf(PROJECT, 'a TOTP code for the test account', GWORK, 'master');
    expect(a.say).toContain(ENROLL);
    expect(a.say).toContain("Only a production account's one-time code comes from the owner");
  });

  it('keeps an item already named for a one-time code held, whatever the environment', () => {
    const a = answerOf(PROJECT, 'a dev test account with TOTP', { ...GWORK, secrets: ['ops/totp-seed'] }, 'master');
    expect(a.held.map((h) => h.name)).toEqual(['secret://ops/totp-seed']);
    expect(a.say).not.toContain(ENROLL);
  });
});

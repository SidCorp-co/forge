// @direct-test-of packages/core/src/capabilities/holders-said.ts
import { describe, expect, it } from 'vitest';
import { answerOf } from './check.js';
import type { Holdings } from './holdings.js';

const PROJECT = 'd1bb4907-74d9-4228-85ff-76121523af7d';

const HELD: Holdings = {
  intakeKeys: [],
  accounts: [
    {
      profile: 'live',
      actor: 'tester',
      role: 'project-member',
      environments: ['live'],
      unaddressed: null,
    },
  ],
  strayTestSecrets: ['growth-admin'],
  secrets: ['ci/registry-token'],
  secretRoutes: {},
  variables: [],
  environments: [
    { name: 'live', tier: 'production', url: 'https://growth.example.test', testing: 'live' },
  ],
  boxes: [{ mode: 'browser', devices: 1, online: 1 }],
  storeTracks: [],
};

describe('who holds an account or takes a human step (ISS-2396 c8)', () => {
  const TWO: Holdings = {
    ...HELD,
    accounts: [
      {
        profile: 'live',
        actor: 'tester',
        role: 'project-member',
        environments: ['live'],
        unaddressed: null,
      },
      {
        profile: 'live',
        actor: 'admin',
        role: 'org-owner',
        environments: ['live'],
        unaddressed: null,
      },
    ],
  };
  const CAPTCHA = 'a person to tick a Cloudflare captcha when signing up a test account';
  const EPOD = 'epod account';

  it('offers no test account for a human step, says nobody is recorded and who is asked before the owner', () => {
    const a = answerOf(PROJECT, CAPTCHA, TWO, 'master');
    expect(a.held).toEqual([]);
    expect(a.say).toContain('Forge knows of no holder');
    expect(a.say).toContain('the coordinator or the master of the project that may hold it');
    expect(a.say).toContain('the owner only after they could not');
    expect(a.say).toContain('never pass a check meant for a human yourself');
    expect(a.say).not.toContain('do not tell anyone it is missing');
  });

  it('names a recorded holder of the step and how to ask them, offering no test account', () => {
    const holders = [
      {
        kind: 'step' as const,
        who: 'Tuyen',
        what: 'ticks the Cloudflare captcha on a sign-up',
        ask: 'the EPOD-Dev room, thread sign-ups',
      },
    ];
    const a = answerOf(PROJECT, CAPTCHA, { ...TWO, holders }, 'master');
    expect(a.held).toEqual([]);
    expect(a.holders).toEqual(holders);
    expect(a.say).toContain('Tuyen');
    expect(a.say).toContain('the EPOD-Dev room, thread sign-ups');
  });

  it('sends an unheld named account to the coordinator or master first, never straight to the owner', () => {
    const a = answerOf(PROJECT, EPOD, TWO, 'master');
    expect(a.held).toEqual([]);
    expect(a.say).toContain('Forge knows of no holder');
    expect(a.say).toContain('the owner only after they could not');
    expect(a.say).not.toContain('the owner supplies it');
  });

  it('names a recorded holder of the account', () => {
    const holders = [
      {
        kind: 'account' as const,
        who: 'the epod master',
        what: 'the EPOD admin account',
        ask: 'a handoff to the epod project',
      },
    ];
    const a = answerOf(PROJECT, EPOD, { ...TWO, holders }, 'master');
    expect(a.holders).toEqual(holders);
    expect(a.say).toContain('the epod master holds the EPOD admin account');
    expect(a.say).toContain('a handoff to the epod project');
  });
});

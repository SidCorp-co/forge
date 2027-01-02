// @direct-test-of packages/core/src/capabilities/holders-said.ts
// @direct-test-of packages/core/src/capabilities/index-text.ts
import { describe, expect, it } from 'vitest';
import { answerOf } from './check.js';
import { wantsHumanStep } from './holders-said.js';
import type { Holdings } from './holdings.js';
import { holdingsLines } from './index-text.js';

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

  // the 1207 judge: the same step in other words got the test accounts, or "the owner supplies it"
  it.each([
    'tick the Cloudflare checkbox to create a test account',
    'someone to pass the phone number check on the sign-up page',
    "click I'm not a robot on the registration form",
    'solve the Cloudflare challenge on sign up',
  ])('reads %j as a human step, offering no test account', (want) => {
    const a = answerOf(PROJECT, want, TWO, 'master');
    expect(a.held).toEqual([]);
    expect(a.say).toContain('Forge knows of no holder');
    expect(a.say).toContain('never pass a check meant for a human yourself');
    expect(a.say).not.toContain('do not tell anyone it is missing');
    expect(a.say).not.toContain('the owner supplies it');
  });

  it.each([
    'a test account to sign in',
    'the CI check token',
    'a key to pass the typecheck',
  ])('does not read %j as a human step', (want) => {
    expect(wantsHumanStep(want)).toBe(false);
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

describe('a test login kept on a runner box (ISS-2284 c94)', () => {
  const PROD_ONLY: Holdings = {
    ...HELD,
    accounts: [],
    strayTestSecrets: [],
    environments: [
      { name: 'prod', tier: 'production', url: 'https://app.example.test', testing: null },
    ],
  };
  const ON_BOX = {
    environment: 'prod',
    name: 'owner',
    role: 'org-owner' as const,
    box: 'sid-xeon-1',
    path: '~/secrets/owner.json',
  };

  it('is named as held on its box with its path, and listed in the orientation', () => {
    const a = answerOf(
      PROJECT,
      'a test account to sign in',
      { ...PROD_ONLY, boxLogins: [ON_BOX] },
      'master',
    );
    const held = a.held.find((h) => h.name === 'box://sid-xeon-1/prod/owner');
    expect(held?.what).toContain('kept on runner box sid-xeon-1 at ~/secrets/owner.json');
    expect(held?.door).toContain('a master on another box asks the master on sid-xeon-1');
    expect(a.say).not.toContain('Forge knows of no test login');
    const lines = holdingsLines({ ...PROD_ONLY, boxLogins: [ON_BOX] }, 'master').join('\n');
    expect(lines).toContain('owner (org-owner, prod) on box sid-xeon-1 at ~/secrets/owner.json');
  });

  it('with none declared, says Forge knows of no test login and how to declare one, before asking a person', () => {
    const a = answerOf(PROJECT, 'a test account to sign in', PROD_ONLY, 'master');
    expect(a.say).toContain('Forge knows of no test login for this project');
    expect(a.say.indexOf('`boxLogins`')).toBeLessThan(a.say.indexOf('ask the coordinator'));
  });
});

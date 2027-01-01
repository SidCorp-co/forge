// @direct-test-of packages/core/src/capabilities/check.ts
// ISS-1693: the check names what Forge holds and its door, planted with the two cases of 2026-12-08 (a
// Forge Box as the browser, the two test-scope secrets as a live test account), and says plainly where
// Forge holds none.

import { describe, expect, it } from 'vitest';
import {
  answerOf,
  heldOf,
  kindsOfWords,
  missingGrantsOf,
  namedThingsOf,
  notHeldByName,
} from './check.js';
import { type Holdings, namesNoSignInAddress } from './holdings.js';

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
const NONE: Holdings = {
  intakeKeys: [],
  accounts: [],
  strayTestSecrets: [],
  secrets: [],
  secretRoutes: {},
  variables: [],
  environments: [],
  boxes: [],
  storeTracks: [],
};

// a key is the owner's to supply; an account asks whoever holds it first, the owner only after (ISS-2396 c8)
const NOT_HELD = /it is not held(, and the owner supplies it|\. Forge knows of no holder.+the owner only after they could not)/;

describe('the capability check (ISS-1693)', () => {
  it('says a TOTP or MFA code is not held and the owner supplies it, a held account still held (ISS-2092 c9)', () => {
    for (const want of [
      'a TOTP MFA code to sign in to the hosting console',
      'the 2FA code for the admin login',
      'an authenticator one-time code',
    ]) {
      const a = answerOf(PROJECT, want, HELD, 'master');
      expect(a.held, want).toEqual([]);
      expect(a.say, want).toMatch(NOT_HELD);
      expect(a.say, want).not.toContain('do not tell anyone it is missing');
    }
    const kept = answerOf(
      PROJECT,
      'the totp code',
      { ...HELD, secrets: ['ops/totp-seed'] },
      'master',
    );
    expect(kept.held.map((h) => h.name)).toEqual(['secret://ops/totp-seed']);
    const account = answerOf(PROJECT, 'a test account to sign in on live', HELD, 'master');
    expect(account.held.map((h) => h.name)).toContain('live/tester');
    expect(account.say).toContain('do not tell anyone it is missing');
  });

  it('says nothing matched by name when a key is wanted for a thing no held secret names', () => {
    const held = { ...HELD, secrets: ['dev/orchestrator', 'dev/qa'] };
    const a = answerOf(PROJECT, 'an API key for Sentry', held, 'master');
    expect(a.held).toEqual([]);
    expect(a.heldNone).toEqual(['key']);
    expect(a.say).toContain('Forge holds nothing named for sentry');
    expect(a.say).not.toContain('do not tell anyone it is missing');
    const named = answerOf(PROJECT, 'the key for orchestrator', held, 'master');
    expect(named.say).toContain('do not tell anyone it is missing');
  });

  it('reads the named thing in any word order, and reports one no held secret carries as not held', () => {
    const held = { ...HELD, secrets: ['dev/orchestrator', 'dev/qa'] };
    for (const want of [
      'I need a Sentry API key to read the error',
      'I have no Sentry token',
      'an API key for Sentry',
    ]) {
      const a = answerOf(PROJECT, want, held, 'master');
      expect(a.say, want).toContain('Forge holds nothing named for sentry');
      expect(a.say, want).not.toContain('do not tell anyone it is missing');
      expect(notHeldByName(want, heldOf(held, PROJECT, 'master'), a.kinds), want).toEqual([
        'sentry',
      ]);
    }
    const named = answerOf(PROJECT, 'I need the orchestrator token', held, 'master');
    expect(named.say).toContain('do not tell anyone it is missing');
    expect(notHeldByName('I need the orchestrator token', named.held, named.kinds)).toEqual([]);
    expect(namedThingsOf('I need the key to read the logs')).toEqual([]);
  });

  it('names the Forge Box and both test-scope secrets for the master that said it had no browser or login', () => {
    const a = answerOf(
      PROJECT,
      'I have no browser and no live test account to walk the dashboard',
      HELD,
      'master',
    );
    expect(a.kinds).toEqual(['account', 'browser']);
    expect(a.read).toBe('from-words');
    const names = a.held.map((h) => h.name);
    expect(names).toEqual(['live/tester', 'secret://test/growth-admin', 'forge-box browser']);
    expect(a.held.find((h) => h.kind === 'browser')?.door).toContain(
      `POST /api/projects/${PROJECT}/boxes`,
    );
    expect(a.held.find((h) => h.name === 'live/tester')?.door).toContain(
      'testing-profiles/live/secrets?actor=tester&environment=live',
    );
    expect(a.say).toContain('do not tell anyone it is missing');
  });

  it('gives a room agent its own doors, and never a value or a host', () => {
    const a = answerOf(PROJECT, 'a login and a browser to open the dashboard', HELD, 'room');
    const doors = a.held.map((h) => h.door).join('\n');
    expect(doors).toContain('support.look');
    expect(JSON.stringify(a)).not.toContain('growth.example.test');
  });

  it('answers only the kind asked, and says the kind it holds none of', () => {
    const a = answerOf(
      PROJECT,
      'a browser and an android emulator',
      { ...HELD, boxes: [] },
      'master',
    );
    expect(a.held).toEqual([]);
    expect(a.heldNone).toEqual(['browser']);
    expect(a.say).toContain('Forge holds nothing of browser');
  });

  it('tells everything held where the words name no kind, and reads a named kind as named', () => {
    const vague = answerOf(PROJECT, 'something to test with', HELD, 'master');
    expect(vague.kinds).toEqual(['other']);
    expect(vague.held.length).toBe(5);
    const named = answerOf(PROJECT, 'something to test with', HELD, 'master', 'environment');
    expect(named.read).toBe('named');
    expect(named.held.map((h) => h.kind)).toEqual(['environment']);
  });

  it('says a project holding nothing holds nothing, the one case a resource is missing', () => {
    const a = answerOf(PROJECT, 'a test account', NONE, 'master');
    expect(a.held).toEqual([]);
    expect(a.say).toContain('the one case where it is missing');
  });

  it('reads kinds from plain sentences', () => {
    expect(kindsOfWords('I need the staging url')).toEqual(['environment']);
    expect(kindsOfWords('an API key')).toEqual(['key']);
    expect(kindsOfWords('sign in as a tester in chrome')).toEqual(['account', 'browser']);
    expect(kindsOfWords('good morning')).toEqual([]);
  });

  // ISS-1987: a live-check step with no report-intake key skipped silently; the check names the grant
  it('names the missing report-intake grant, its door and the skip reason where none is minted', () => {
    const held = { ...HELD, secrets: ['dev/orchestrator', 'dev/qa'] };
    for (const want of ['a report intake key', 'the report-scope key to file a report']) {
      const a = answerOf(PROJECT, want, held, 'master');
      expect(a.missingGrants, want).toHaveLength(1);
      expect(a.missingGrants?.[0]?.door).toContain(`/api/projects/${PROJECT}/feedback/server-keys`);
      expect(a.missingGrants?.[0]?.skipReason).toContain('report-scope intake key');
      expect(a.say, want).toContain('Grant missing');
      expect(a.say, want).not.toContain('do not tell anyone it is missing');
    }
    expect(answerOf(PROJECT, 'a report intake key', NONE, 'master').say).toContain('Grant missing');
    expect(missingGrantsOf('an API key for Sentry', held, PROJECT)).toEqual([]);
  });

  it('names the intake key held and its door, and no grant missing', () => {
    const held = { ...HELD, intakeKeys: [{ product: 'epod', prefix: 'fsk_ab12' }] };
    const a = answerOf(PROJECT, 'a report intake key', held, 'master');
    expect(a.missingGrants).toBeUndefined();
    expect(a.held.map((h) => h.name)).toContain('intake-key:epod');
    expect(a.held[0]?.door).toContain('feedback/server-keys');
    expect(a.say).toContain('do not tell anyone it is missing');
  });

  it('reads a key held only as a secret-typed variable as held, naming it and the run door, never the owner to supply (ISS-2177)', () => {
    const only: Holdings = {
      ...NONE,
      variables: [{ key: 'CABYCTL_KEY', environment: 'production' }],
    };
    const a = answerOf(PROJECT, 'the mail management API key', only, 'master');
    expect(a.heldNone).toEqual([]);
    expect(a.held.map((h) => h.name)).toEqual(['variable://CABYCTL_KEY@production']);
    expect(a.held[0]?.door).toContain(`/api/jobs/self/variables/production?project=${PROJECT}`);
    expect(a.held[0]?.door).toContain('/api/jobs/<run>/variables/production');
    expect(a.say).toContain('CABYCTL_KEY');
    expect(a.say).toContain('before you ask anyone');
    expect(a.say).not.toContain("owner's to supply");
    const named = answerOf(PROJECT, 'the cabyctl key', only, 'master');
    expect(named.say).toContain('do not tell anyone it is missing');
    const room = answerOf(PROJECT, 'the mail management API key', only, 'room');
    expect(room.held[0]?.door).toContain('support.ask_master');
  });

  it('still says it is the owner to supply where the project holds neither a secret nor a variable (ISS-2177)', () => {
    const a = answerOf(PROJECT, 'the mail management API key', NONE, 'master');
    expect(a.heldNone).toEqual(['key']);
    expect(a.say).toContain("owner's to supply");
  });

  it('points a key or account it does not hold at the cross-project lookup before missing (ISS-2092 c16)', () => {
    const door = `GET /api/projects/${PROJECT}/variables/stored-where?q=`;
    const unnamed = answerOf(PROJECT, 'the HP HOME admin API key', HELD, 'master');
    expect(unnamed.say).toContain(door);
    expect(unnamed.say.indexOf(door)).toBeLessThan(unnamed.say.indexOf('the owner supplies it'));
    const none = answerOf(PROJECT, 'a test account', NONE, 'master');
    expect(none.say).toContain(door);
    expect(none.say.indexOf(door)).toBeLessThan(
      none.say.indexOf('the one case where it is missing'),
    );
    const room = answerOf(PROJECT, 'the HP HOME admin password key', NONE, 'room');
    expect(room.say).toContain('support.ask_master to look it up across the projects');
    expect(room.say).not.toContain('stored-where');
    const held = answerOf(PROJECT, 'the HP HOME admin password', HELD, 'master');
    expect(held.say).toContain('do not tell anyone it is missing');
    expect(held.say).toContain(`If none of them is the one you named, look across every project`);
    expect(answerOf(PROJECT, 'a browser', NONE, 'master').say).not.toContain('stored-where');
    expect(answerOf(PROJECT, 'a browser', HELD, 'master').say).not.toContain('stored-where');
  });
});

describe('a capability answer names the thing asked (ISS-2092 c9)', () => {
  it('says a named thing no held item carries is not held by name, whatever kind the words read as (ISS-2092 c9)', () => {
    const held = { ...HELD, secrets: ['dev/orchestrator', 'dev/qa'] };
    for (const [want, thing] of [
      ['SENTRY_AUTH_TOKEN', 'sentry_auth_token'],
      ['Sentry', 'sentry'],
      ['sentry', 'sentry'],
      ['can I get the sentry credentials', 'sentry'],
    ] as const) {
      const a = answerOf(PROJECT, want, held, 'master');
      expect(a.say, want).toContain(`Forge holds nothing named for ${thing}`);
      expect(a.say, want).toMatch(NOT_HELD);
      expect(a.say, want).not.toContain('do not tell anyone it is missing');
      expect(a.say, want).not.toMatch(/holds \d+ {2}item/);
      expect(notHeldByName(want, heldOf(held, PROJECT, 'master'), a.kinds), want).toEqual([thing]);
    }
  });

  // the live fail of 2026-12-26: forge holds room/h-authorization-* secrets, and "auth" read as held
  // inside "authorization"; the ask was counted for a held resource and every held item offered
  it('answers a Sentry key not held and counts the kind missing, however the ask is worded (ISS-2092 c9)', () => {
    const forge: Holdings = {
      ...HELD,
      accounts: [
        {
          profile: 'dev',
          actor: 'owner',
          role: 'org-owner',
          environments: ['dev'],
          unaddressed: null,
        },
        {
          profile: 'dev',
          actor: 'member',
          role: 'project-member',
          environments: ['dev'],
          unaddressed: null,
        },
      ],
      strayTestSecrets: [],
      secrets: [
        'dev/orchestrator',
        'dev/qa',
        'integration/forge-beta-token',
        'room/h-authorization-key-9563ef',
        'room/h-authorization-token-ca41c4',
      ],
    };
    for (const want of [
      'I need a Sentry API key',
      'an API key for Sentry',
      'SENTRY_AUTH_TOKEN',
      'Sentry',
      'can I get the sentry credentials',
      'sentry auth token',
      'the Sentry auth token to read the crash',
      'a token to call the Sentry API',
      'Sentry DSN',
      'a Sentry login',
      'I have no Sentry token',
    ]) {
      const a = answerOf(PROJECT, want, forge, 'master');
      expect(a.say, want).toMatch(NOT_HELD);
      expect(a.say, want).not.toContain('already holds');
      expect(a.held, want).toEqual([]);
      expect(a.heldNone.length, want).toBeGreaterThan(0);
      const room = answerOf(PROJECT, want, forge, 'room');
      expect(room.say, want).toMatch(NOT_HELD);
    }
    const account = answerOf(PROJECT, 'a dev test account to sign in', forge, 'master');
    expect(account.held.map((h) => h.name)).toEqual(['dev/owner', 'dev/member']);
    expect(account.say).toContain('do not tell anyone it is missing');
    const beta = answerOf(PROJECT, 'the forge beta token', forge, 'master');
    expect(beta.held.map((h) => h.name)).toContain('secret://integration/forge-beta-token');
    const authz = answerOf(PROJECT, 'the authorization key', forge, 'master');
    expect(authz.say).toContain('do not tell anyone it is missing');
  });

  it('still answers held where the named thing is held, under any kind the words read as (ISS-2092 c9)', () => {
    const sentry: Holdings = {
      ...HELD,
      variables: [{ key: 'SENTRY_AUTH_TOKEN', environment: 'production' }],
    };
    for (const want of ['SENTRY_AUTH_TOKEN', 'Sentry', 'can I get the sentry credentials']) {
      const a = answerOf(PROJECT, want, sentry, 'master');
      expect(
        a.held.map((h) => h.name),
        want,
      ).toContain('variable://SENTRY_AUTH_TOKEN@production');
      expect(a.say, want).toContain('do not tell anyone it is missing');
      expect(notHeldByName(want, a.held, a.kinds), want).toEqual([]);
    }
    const asSecret = answerOf(
      PROJECT,
      'the sentry credentials',
      { ...HELD, secrets: ['ops/sentry-dsn'] },
      'master',
    );
    expect(asSecret.held.map((h) => h.name)).toContain('secret://ops/sentry-dsn');
    expect(asSecret.say).toContain('do not tell anyone it is missing');
  });
});

describe('an ask to read a secret value names who may reveal it (ISS-2289 c43, ISS-2266)', () => {
  const epod: Holdings = {
    ...NONE,
    variables: [{ key: 'SENTRY_AUTH_TOKEN', environment: 'production' }],
  };

  it('names a credential holding env.manage, person or agent, and the audited reveal door', () => {
    const a = answerOf(PROJECT, 'read the value of the Sentry secret', epod, 'master');
    expect(a.say).toContain('a credential holding env.manage');
    expect(a.say).toContain(`POST /api/projects/${PROJECT}/variables/<variable>/reveal`);
    expect(a.say).toContain('audited');
    expect(a.say).toContain("a person's or an agent's");
    expect(a.say).not.toContain('VARIABLE_VALUE_AGENT_REFUSED');
  });

  it('says nothing of the reveal to an ask for a key that is no value read', () => {
    const a = answerOf(PROJECT, 'the Sentry secret', epod, 'master');
    expect(a.say).not.toContain('env.manage');
  });
});

describe('a stored secret names how it is read (ISS-2219 c1, c2, c5)', () => {
  const held: Holdings = {
    ...NONE,
    secrets: ['test-store/docs-key', 'test-store/runs-key', 'ci/judge-key', 'ops/loose-key'],
    secretRoutes: {
      'test-store/docs-key': { acting: ['master', 'runs'], profiles: [] },
      'test-store/runs-key': { acting: ['runs'], profiles: [] },
      'ci/judge-key': { acting: null, profiles: ['live'] },
      'ops/loose-key': { acting: null, profiles: [] },
    },
  };
  const door = (name: string) => {
    const one = heldOf(held, PROJECT, 'master').find((h) => h.name === `secret://${name}`);
    if (!one) throw new Error(`${name} is not listed`);
    return one;
  };

  it('gives an acting secret its read address and permitted readers, never a testing profile', () => {
    const docs = door('test-store/docs-key');
    expect(docs.what).toContain("read by the project's master or a declared run");
    expect(docs.door).toContain(
      `forge-runner api projects/${PROJECT}/acting-secrets/test-store/docs-key`,
    );
    expect(docs.door).toContain('with the box credential and no run id');
    expect(docs.door).toContain('?run=<its run id>');
    expect(`${docs.what} ${docs.door}`).not.toContain('testing profile that names it');
    const runs = door('test-store/runs-key');
    expect(runs.door).toContain('?run=<its run id>');
    expect(runs.door).not.toContain("project's master reads");
  });

  it('sends a testing secret to its profile, and offers no route for one with neither', () => {
    expect(door('ci/judge-key').door).toContain('testing profile live');
    const loose = door('ops/loose-key');
    expect(loose.door).toMatch(/^no read route/);
    expect(loose.door).not.toContain('acting-secrets/');
    expect(loose.door).not.toContain('testing-profiles/');
  });
});

describe('a test account whose sign-in wants an Origin it does not hold (ISS-2221 c2, ISS-2284 c27)', () => {
  const wanting: Holdings = {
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
        role: 'project-admin',
        environments: ['live'],
        needsOrigin: true,
        unaddressed: null,
      },
    ],
  };

  it('is not listed as held, and the answer says what it lacks and how it is set', () => {
    const a = answerOf(PROJECT, 'a test account to sign in on live', wanting, 'master');
    const names = a.held.map((h) => h.name);
    expect(names).toContain('live/tester');
    expect(names).not.toContain('live/admin');
    expect(a.say).toContain('Test account live/admin is stored but not usable');
    expect(a.say).toContain('`signInOrigin`');
  });

  it('says nothing of it to a want for something else', () => {
    const a = answerOf(PROJECT, 'an API key for Sentry', wanting, 'master');
    expect(a.say).not.toContain('live/admin');
  });
});

// FB-1709: an account holding only username and password was offered as one that signs in.
describe('a test account with no sign-in address (ISS-2095 c60)', () => {
  const at = { projectId: PROJECT, scope: 'test', name: 'sim-employee' };
  const held: Holdings = {
    ...HELD,
    accounts: [
      {
        profile: 'stg',
        actor: 'employee',
        role: 'project-member',
        environments: ['staging'],
        unaddressed: at,
      },
    ],
  };

  it('is offered as one that cannot sign in yet, with the filled call and who makes it', () => {
    const [account] = heldOf(held, PROJECT, 'master').filter((h) => h.kind === 'account');
    expect(account?.what).toContain('cannot sign in yet');
    expect(account?.what).toContain('names no sign-in address');
    expect(account?.what).not.toContain('signs in on');
    expect(account?.door).toContain(
      `PATCH /api/projects/${PROJECT}/variables/<the id of secret://test/sim-employee> {"set":{"loginRoute"`,
    );
    expect(account?.door).toContain("Who makes it: the project's master or a project admin");
    const [room] = heldOf(held, PROJECT, 'room').filter((h) => h.kind === 'account');
    expect(room?.door).toContain('support.ask_master');
  });

  it('reads a secret with a route or a loginUrl path as addressed, and a bare account and password as not', () => {
    const pw = { username: 'u', password: 'p' };
    expect(namesNoSignInAddress(JSON.stringify(pw))).toBe(true);
    expect(namesNoSignInAddress(JSON.stringify({ ...pw, loginUrl: 'https://a.test/' }))).toBe(true);
    expect(namesNoSignInAddress(JSON.stringify({ ...pw, loginRoute: '/api/auth' }))).toBe(false);
    expect(namesNoSignInAddress(JSON.stringify({ ...pw, loginUrl: 'https://a.test/login' }))).toBe(
      false,
    );
    expect(namesNoSignInAddress(JSON.stringify({ token: 'k' }))).toBe(false);
    expect(namesNoSignInAddress('plain-api-key')).toBe(false);
  });
});

// ISS-2396 c8 (FB-1806, REQ-129 BC-2): a project with two test accounts was asked for a person to tick a
// Cloudflare captcha and answered with its test accounts and "ask nobody"; asked for an epod account it
// sent the agent to the owner. A recorded holder is named with how to ask them; with none recorded, the
// coordinator or the master of the project that may hold it is asked first, the owner only after.
describe('who holds an account or takes a human step (ISS-2396 c8)', () => {
  const TWO: Holdings = {
    ...HELD,
    accounts: [
      { profile: 'live', actor: 'tester', role: 'project-member', environments: ['live'], unaddressed: null },
      { profile: 'live', actor: 'admin', role: 'org-owner', environments: ['live'], unaddressed: null },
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
      { kind: 'step' as const, who: 'Tuyen', what: 'ticks the Cloudflare captcha on a sign-up', ask: 'the EPOD-Dev room, thread sign-ups' },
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
      { kind: 'account' as const, who: 'the epod master', what: 'the EPOD admin account', ask: 'a handoff to the epod project' },
    ];
    const a = answerOf(PROJECT, EPOD, { ...TWO, holders }, 'master');
    expect(a.holders).toEqual(holders);
    expect(a.say).toContain('the epod master holds the EPOD admin account');
    expect(a.say).toContain('a handoff to the epod project');
  });
});

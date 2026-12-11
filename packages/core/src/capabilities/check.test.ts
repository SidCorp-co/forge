// @direct-test-of packages/core/src/capabilities/check.ts
// ISS-1693: the check names what Forge holds and its door, planted with the two cases of 2026-12-08 (a
// Forge Box as the browser, the two test-scope secrets as a live test account), and says plainly where
// Forge holds none.

import { describe, expect, it } from 'vitest';
import { answerOf, keyNotHeldByName, kindsOfWords, namedThingsOf } from './check.js';
import type { Holdings } from './holdings.js';

const PROJECT = 'd1bb4907-74d9-4228-85ff-76121523af7d';

const HELD: Holdings = {
  accounts: [{ profile: 'live', actor: 'tester', role: 'project-member', environments: ['live'] }],
  strayTestSecrets: ['growth-admin'],
  secrets: ['ci/registry-token'],
  environments: [
    { name: 'live', tier: 'production', url: 'https://growth.example.test', testing: 'live' },
  ],
  boxes: [{ mode: 'browser', devices: 1, online: 1 }],
};
const NONE: Holdings = {
  accounts: [],
  strayTestSecrets: [],
  secrets: [],
  environments: [],
  boxes: [],
};

describe('the capability check (ISS-1693)', () => {
  it('says nothing matched by name when a key is wanted for a thing no held secret names', () => {
    const held = { ...HELD, secrets: ['dev/orchestrator', 'dev/qa'] };
    const a = answerOf(PROJECT, 'an API key for Sentry', held, 'master');
    expect(a.held.map((h) => h.name)).toEqual(['secret://dev/orchestrator', 'secret://dev/qa']);
    expect(a.say).toContain('nothing found matching it by name');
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
      expect(a.say, want).toContain('nothing found matching it by name');
      expect(a.say, want).not.toContain('do not tell anyone it is missing');
      expect(keyNotHeldByName(want, a.held, a.kinds), want).toEqual(['sentry']);
    }
    const named = answerOf(PROJECT, 'I need the orchestrator token', held, 'master');
    expect(named.say).toContain('do not tell anyone it is missing');
    expect(keyNotHeldByName('I need the orchestrator token', named.held, named.kinds)).toEqual([]);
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
});

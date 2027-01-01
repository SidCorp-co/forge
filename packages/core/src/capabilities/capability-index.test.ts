// @direct-test-of packages/core/src/capabilities/index-text.ts
// @direct-test-of packages/core/src/capabilities/for-prompt.ts
// ISS-1693: the capability index every master and room prompt carries is generated from the guides
// registry and what the project holds, stays inside its budget, and goes red naming a guide or a door
// it leaves out.

import { describe, expect, it } from 'vitest';
import { getGuideMeta, listGuides } from '../guides/index.js';
import { INDEX_GIVES_MAX, INDEX_WHEN_MAX } from '../guides/types.js';
import { agentGuides } from './for-prompt.js';
import type { HeldAccount, Holdings } from './holdings.js';
import {
  CAPABILITY_HOLDINGS_MAX_CHARS,
  CAPABILITY_INDEX_GUIDES_MAX_CHARS,
  CAPABILITY_INDEX_MAX_CHARS,
  capabilityIndexText,
  capabilityIndexUnavailable,
  holdingsLines,
  type IndexedGuide,
  indexGaps,
} from './index-text.js';
import { ORVIO_TRACKS } from './orvio-tracks.fixture.js';

const PROJECT = 'd1bb4907-74d9-4228-85ff-76121523af7d';

/** The two cases of 2026-12-08: a Forge Box as the browser, and two test-scope secrets as a live account. */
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
  secrets: [],
  secretRoutes: {},
  variables: [],
  environments: [
    { name: 'live', tier: 'production', url: 'https://growth.example.test', testing: 'live' },
  ],
  boxes: [{ mode: 'browser', devices: 1, online: 1 }],
  storeTracks: [],
};

const build = (
  audience: 'master' | 'room',
  over: Partial<Parameters<typeof capabilityIndexText>[0]> = {},
) =>
  capabilityIndexText({
    projectId: PROJECT,
    audience,
    guides: agentGuides(),
    holdings: HELD,
    read: (slug) => `read ${slug}`,
    depth: 2,
    ...over,
  });

// The real shape of forge, epod, agenfold, sid-desk and adminhub-api (2026-12-10): many environments,
// many accounts across profiles, many stored secrets. Built from fixed small holdings the index
// passed at 4590-4969 and threw 5007/5047 on these.
const HEAVY: Holdings = {
  intakeKeys: [],
  variables: [],
  accounts: Array.from({ length: 12 }, (_, i) => ({
    profile: `profile-${i % 4}`,
    actor: `tester-account-${i}`,
    role: i % 2 ? 'project-member' : 'organization-administrator',
    environments: ['development', 'staging', 'production'],
    unaddressed: null,
  })),
  strayTestSecrets: Array.from({ length: 9 }, (_, i) => `growth-admin-credential-${i}`),
  secrets: Array.from({ length: 30 }, (_, i) => `deploy/coolify-application-token-${i}`),
  secretRoutes: {},
  environments: Array.from({ length: 10 }, (_, i) => ({
    name: `environment-number-${i}`,
    tier: i === 0 ? 'production' : 'staging',
    url: `https://environment-number-${i}.projects.example-company.test`,
    testing: 'profile-0',
  })),
  boxes: [
    { mode: 'browser', devices: 3, online: 2 },
    { mode: 'android', devices: 1, online: 1 },
    { mode: 'desktop', devices: 2, online: 0 },
  ],
  storeTracks: ORVIO_TRACKS,
};

describe('the capability index (ISS-1693)', () => {
  for (const audience of ['master', 'room'] as const) {
    it(`names every agent-audience guide and its first door for a ${audience}, inside its budget`, () => {
      const guides = agentGuides();
      expect(guides.length).toBeGreaterThan(30);
      const text = build(audience);
      expect(indexGaps(text, guides)).toEqual([]);
      expect(text.length).toBeLessThanOrEqual(CAPABILITY_INDEX_MAX_CHARS);
    });
  }

  it('goes red naming the guide a registry grows that the index does not carry', () => {
    const guides = agentGuides();
    const text = build('master');
    const grown: IndexedGuide[] = [
      ...guides,
      { slug: 'a-new-capability', gives: 'a thing', when: 'you need it' },
    ];
    expect(indexGaps(text, grown)).toEqual(['guide a-new-capability']);
  });

  it('goes red naming the door a guide gained that its index line does not name', () => {
    const guides = agentGuides();
    const text = build('master');
    const boxes = guides.find((g) => g.slug === 'boxes');
    expect(boxes?.doors?.[0]).toBeTruthy();
    const regrown = guides.map((g) =>
      g.slug === 'dispatch' ? { ...g, doors: ['POST /api/dispatch/waves'] } : g,
    );
    expect(indexGaps(text, regrown)).toEqual(['door POST /api/dispatch/waves of guide dispatch']);
  });

  it('goes red naming a guide whose line states no when, and one cut mid-phrase', () => {
    const guides = agentGuides();
    const text = build('master');
    const noWhen = guides.map((g) => (g.slug === 'qa' ? { ...g, when: '' } : g));
    expect(indexGaps(text, noWhen)).toEqual(['when of guide qa']);
    const cut = text.replace(/^(- qa: .*)$/m, '$1…');
    expect(indexGaps(cut, guides)).toContain('cut line of guide qa');
  });

  it('gives every guide a line that says what it gives, when to reach for it and a door, none cut', () => {
    const text = build('master');
    const lines = text.split('\n').filter((l) => /^- [a-z0-9-]+: .*; when .* → /.test(l));
    expect(lines.length).toBe(agentGuides().filter((g) => g.doors?.length).length);
    expect(text.split('\n').filter((l) => /^- [a-z0-9-]+: .*; when /.test(l)).length).toBe(
      agentGuides().length,
    );
    expect(text).not.toContain('…');
    for (const g of listGuides()) {
      const index = getGuideMeta(g.slug)?.index;
      expect(index?.gives.length, `${g.slug} gives`).toBeGreaterThan(0);
      expect(index?.gives.length, `${g.slug} gives`).toBeLessThanOrEqual(INDEX_GIVES_MAX);
      expect(index?.when.length, `${g.slug} when`).toBeGreaterThan(0);
      expect(index?.when.length, `${g.slug} when`).toBeLessThanOrEqual(INDEX_WHEN_MAX);
    }
    // the count is the guide's own other doors: a door the boxes guide gains moves it, never this line
    const boxDoors = getGuideMeta('boxes')?.doors ?? [];
    expect(text).toContain(
      `- boxes: a watchable browser, android or desktop; when you build or judge a screen → POST projects/:id/boxes (+${boxDoors.length - 1})`,
    );
    expect(text).toContain(
      '- qa: judging an issue someone else built; when you judge a running build',
    );
  });

  it('is refused by name when the guides outgrow the budget, never cut in silence', () => {
    const many = Array.from({ length: 400 }, (_, i) => ({
      slug: `capability-number-${i}`,
      gives: 'A thing.',
      when: 'you need it',
    }));
    expect(() => build('master', { guides: many })).toThrow(
      new RegExp(
        `own text takes \\d+ characters, over its budget of ${CAPABILITY_INDEX_GUIDES_MAX_CHARS}`,
      ),
    );
  });

  it('says what the project holds by name: the Forge Box, the test account and the stray test secret', () => {
    const lines = holdingsLines(HELD, 'master').join('\n');
    expect(lines).toContain('Forge Box');
    expect(lines).toContain('browser on 1 device');
    expect(lines).toContain('tester (project-member)');
    expect(lines).toContain('growth-admin');
    expect(lines).not.toContain('growth.example.test');
  });

  for (const audience of ['master', 'room'] as const) {
    it(`carries the whole index for a ${audience} of a project holding the most, inside the budget`, () => {
      const guides = agentGuides();
      const text = build(audience, { holdings: HEAVY });
      expect(indexGaps(text, guides)).toEqual([]);
      expect(text.length).toBeLessThanOrEqual(CAPABILITY_INDEX_MAX_CHARS);
      expect(text).not.toContain('…');
      expect(text).toContain('12: ');
      expect(text).toContain('and 7 more');
    });
  }

  it('tells the agent the index is unavailable, with the check door, where it cannot be built', () => {
    const text = capabilityIndexUnavailable(PROJECT, 'master', 2);
    expect(text).toContain('index unavailable');
    expect(text).toContain(`projects/${PROJECT}/capabilities/check`);
  });

  it('names an environment to a room but never its host', () => {
    const text = build('room');
    expect(text).toContain('live (production)');
    expect(text).not.toContain('growth.example.test');
    expect(text).toContain('support.holds { thread, want }');
  });

  it('says a kind the project holds none of, so a gap is not read as unchecked', () => {
    const none = holdingsLines(
      {
        intakeKeys: [],
        accounts: [],
        strayTestSecrets: [],
        secrets: [],
        secretRoutes: {},
        variables: [],
        environments: [],
        boxes: [],
        storeTracks: [],
      },
      'master',
    ).join('\n');
    expect(none).toContain('Test accounts: none');
    expect(none).toContain('Environments: none declared');
    expect(none).toContain('Forge Box: no bound device');
  });

  it('says a test account with no sign-in address cannot sign in yet, with the call that adds it (ISS-2095 c60)', () => {
    const at = { projectId: 'p-2095', scope: 'test', name: 'sim-hr' };
    const held = { ...HELD, accounts: HELD.accounts.map((a) => ({ ...a, unaddressed: at })) };
    const master = holdingsLines(held, 'master').join('\n');
    expect(master).toContain('tester (project-member, cannot sign in yet)');
    expect(master).toContain(
      'PATCH /api/projects/p-2095/variables/<the id of secret://test/sim-hr> {"set":{"loginRoute"',
    );
    expect(master).toContain(
      "Who makes it: the project's master or a project admin (project.admin)",
    );
    expect(holdingsLines(held, 'room').join('\n')).toContain('support.ask_master to add it');
    const locked = { ...at, adminOnly: true as const };
    const strict = holdingsLines(
      { ...HELD, accounts: HELD.accounts.map((a) => ({ ...a, unaddressed: locked })) },
      'master',
    ).join('\n');
    expect(strict).toContain('Who makes it: a project admin (project.admin) alone');
    expect(strict).not.toContain("project's master or");
    expect(holdingsLines(HELD, 'master').join('\n')).not.toContain('cannot sign in');
  });

  it('says holdings it could not read rather than leaving them out', () => {
    expect(build('master', { holdings: null })).toContain('could not be read');
  });
});

const sign = (name: string, adminOnly?: true) => ({
  projectId: '315dd421-40ad-418d-8b43-c8a48555e61a',
  scope: 'test',
  name,
  ...(adminOnly ? { adminOnly } : {}),
});
const HRM: Holdings = {
  ...HEAVY,
  accounts: [
    ['hr-manager-simulated-account', sign('sim-hr-manager-credential', true)],
    ['employee-simulated-account', sign('sim-employee-credential', true)],
    ['payroll-officer-simulated-account', sign('sim-payroll-officer-credential')],
  ].map(([actor, at]) => ({
    profile: 'hrm-staging-testing-profile',
    actor: actor as string,
    role: 'organization-administrator',
    environments: ['staging'],
    unaddressed: at as ReturnType<typeof sign>,
  })),
  source: {
    projectId: '315dd421-40ad-418d-8b43-c8a48555e61a',
    repository: 'github.com/SidCorp-co/sid-hrm-human-resources-management-platform',
    bound: [],
    covering: [
      {
        connectionId: 'e993dfe5-6a8d-4a88-8e3f-a99f983af353',
        provider: 'github',
        name: 'App',
        evidence: 'installation 1',
      },
    ],
    admins: [
      { name: 'roto', kind: 'agent', owner: false },
      { name: 'chuongld', kind: 'human', owner: true },
      { name: 'hrm-product-owner', kind: 'human', owner: false },
    ],
  },
};

const heldOf = (text: string) => text.slice(text.indexOf('Held ('), text.indexOf('\nGuides ('));

describe('the held block keeps its own budget (ISS-2286 c86, Sentry FORGE-DEV-CORE-4T: 5591 over 5450)', () => {
  for (const audience of ['master', 'room'] as const) {
    it(`planted: a ${audience} of a project holding sid-hrm's shape gets the whole index, never the unavailable one`, () => {
      const guides = agentGuides();
      const text = build(audience, { holdings: HRM });
      expect(indexGaps(text, guides)).toEqual([]);
      expect(text.length).toBeLessThanOrEqual(CAPABILITY_INDEX_MAX_CHARS);
      expect(heldOf(text).length).toBeLessThanOrEqual(CAPABILITY_HOLDINGS_MAX_CHARS);
      expect(text).toContain('- Test accounts: 3: hr-manager-simulated-account');
      expect(text).toContain('- Environments: 10: ');
      expect(text).toContain('- Forge Box: ');
    });
  }

  it('planted: holdings of any size or name length never throw the index away, the block keeping its own budget', () => {
    const huge = (what: string) =>
      Array.from({ length: 50 }, (_, i) => `${what}-${i}-${'x'.repeat(500)}`);
    const held: Holdings = {
      ...HRM,
      accounts: huge('actor').map((actor, i) => ({
        ...(HRM.accounts[i % 3] as HeldAccount),
        actor,
      })),
      strayTestSecrets: huge('stray'),
      secrets: huge('secret'),
      environments: huge('environment').map((name) => ({
        name,
        tier: 'staging',
        url: null,
        testing: null,
      })),
    };
    for (const audience of ['master', 'room'] as const) {
      const text = build(audience, { holdings: held });
      expect(indexGaps(text, agentGuides())).toEqual([]);
      expect(text.length).toBeLessThanOrEqual(CAPABILITY_INDEX_MAX_CHARS);
      expect(heldOf(text).length).toBeLessThanOrEqual(CAPABILITY_HOLDINGS_MAX_CHARS);
      expect(text).toContain('- Other secrets (names only): 50.');
      expect(text).toMatch(
        /- \d+ more held lines left out for length: the check above lists them\./,
      );
    }
  });
});

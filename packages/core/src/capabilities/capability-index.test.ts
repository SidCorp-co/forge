// @direct-test-of packages/core/src/capabilities/index-text.ts
// @direct-test-of packages/core/src/capabilities/for-prompt.ts
// ISS-1693: the capability index every master and room prompt carries is generated from the guides
// registry and what the project holds, stays inside its budget, and goes red naming a guide or a door
// it leaves out.

import { describe, expect, it } from 'vitest';
import { agentGuides } from './for-prompt.js';
import type { Holdings } from './holdings.js';
import {
  CAPABILITY_INDEX_MAX_CHARS,
  capabilityIndexText,
  holdingsLines,
  type IndexedGuide,
  indexGaps,
} from './index-text.js';

const PROJECT = 'd1bb4907-74d9-4228-85ff-76121523af7d';

/** The two cases of 2026-12-08: a Forge Box as the browser, and two test-scope secrets as a live account. */
const HELD: Holdings = {
  accounts: [{ profile: 'live', actor: 'tester', role: 'project-member', environments: ['live'] }],
  strayTestSecrets: ['growth-admin'],
  secrets: [],
  environments: [
    { name: 'live', tier: 'production', url: 'https://growth.example.test', testing: 'live' },
  ],
  boxes: [{ mode: 'browser', devices: 1, online: 1 }],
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
      { slug: 'a-new-capability', summary: 'Something agents can now do.' },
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

  it('is refused by name when the guides outgrow the budget, never cut in silence', () => {
    const many = Array.from({ length: 400 }, (_, i) => ({
      slug: `capability-number-${i}`,
      summary: 'A thing.',
    }));
    expect(() => build('master', { guides: many })).toThrow(/over its budget of 4000/);
  });

  it('says what the project holds by name: the Forge Box, the test account and the stray test secret', () => {
    const lines = holdingsLines(HELD, 'master').join('\n');
    expect(lines).toContain('Forge Box');
    expect(lines).toContain('browser on 1 device');
    expect(lines).toContain('tester (project-member, profile live, signs in on live)');
    expect(lines).toContain('growth-admin');
    expect(lines).toContain('https://growth.example.test');
  });

  it('names an environment to a room but never its host', () => {
    const text = build('room');
    expect(text).toContain('live (production)');
    expect(text).not.toContain('growth.example.test');
    expect(text).toContain('support.holds { thread, want }');
  });

  it('says a kind the project holds none of, so a gap is not read as unchecked', () => {
    const none = holdingsLines(
      { accounts: [], strayTestSecrets: [], secrets: [], environments: [], boxes: [] },
      'master',
    ).join('\n');
    expect(none).toContain('Test accounts held: none');
    expect(none).toContain('Environments: none declared');
    expect(none).toContain('Forge Box: no bound device');
  });

  it('says holdings it could not read rather than leaving them out', () => {
    expect(build('master', { holdings: null })).toContain('could not be read');
  });
});

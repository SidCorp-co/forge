// @direct-test-of packages/core/src/capabilities/index-text.ts
// ISS-2341 c3 and c4 on the Orvio case (FB-1700): the index a master and a room agent read says 1.0.2 is public.

import { describe, expect, it } from 'vitest';
import { agentGuides } from './for-prompt.js';
import { NO_HOLDINGS } from './holdings.js';
import { CAPABILITY_INDEX_MAX_CHARS, capabilityIndexText, storeTracksLine } from './index-text.js';
import { ORVIO_TRACKS } from './orvio-tracks.fixture.js';

const ORVIO = '7e0c9a51-3a1d-4b7e-9d0f-2f6a4c8b1e23';

const indexFor = (audience: 'master' | 'room') =>
  capabilityIndexText({
    projectId: ORVIO,
    audience,
    guides: agentGuides(),
    holdings: { ...NO_HOLDINGS, storeTracks: ORVIO_TRACKS },
    read: (slug) => `read ${slug}`,
    depth: 2,
  });

describe('the store tracks a master and a room agent read (ISS-2341)', () => {
  for (const audience of ['master', 'room'] as const) {
    it(`tells a ${audience} that Orvio 1.0.2 is public on Play production, and to read before asking a promotion`, () => {
      const text = indexFor(audience);
      expect(text).toContain('Orvio play production 1.0.2 (6) 100% since 2026-12-14');
      expect(text).toContain('Orvio POS play production 1.0.3 (13) 100% since 2026-12-01');
      expect(text).toContain(
        'public is released; unlisted is unknown, never unreleased; read before asking a promotion',
      );
      expect(text.length).toBeLessThanOrEqual(CAPABILITY_INDEX_MAX_CHARS);
    });
  }

  it('names public tracks before the rest, counting what it does not name', () => {
    const line = storeTracksLine(ORVIO_TRACKS, 'master');
    expect(line.indexOf('Orvio play production')).toBeLessThan(line.indexOf('and 2 more'));
    expect(line).not.toContain('internal');
    expect(line).toContain('→ GET projects/:id/store-tracks');
  });

  it('points a room agent at its releases read, never a REST path', () => {
    const line = storeTracksLine(ORVIO_TRACKS, 'room');
    expect(line).toContain('support.system');
    expect(line).not.toContain('projects/');
  });

  it('planted: a project that records no store track reads that a missing record is unknown, never unreleased', () => {
    for (const audience of ['master', 'room'] as const) {
      const text = capabilityIndexText({
        projectId: ORVIO,
        audience,
        guides: agentGuides(),
        holdings: NO_HOLDINGS,
        read: (s) => s,
        depth: 2,
      });
      expect(text).toContain(
        '- Store tracks: none recorded; a store or deploy state no record holds is unknown, never unreleased →',
      );
      expect(text.length).toBeLessThanOrEqual(CAPABILITY_INDEX_MAX_CHARS);
    }
  });

  it('tells a project with tracks that an app or version not listed is unknown too', () => {
    expect(storeTracksLine(ORVIO_TRACKS, 'room')).toContain(
      'unlisted is unknown, never unreleased',
    );
  });
});

describe('the source line a master reads (ISS-2394)', () => {
  const source = {
    projectId: ORVIO,
    repository: 'github.com/SidCorp-co/galewshot',
    bound: [],
    covering: [
      { connectionId: ORVIO, provider: 'github', name: 'App', evidence: 'installation 1' },
    ],
    admins: [
      { name: 'roto', kind: 'agent' as const, owner: false },
      { name: 'chuongld', kind: 'human' as const, owner: true },
    ],
  };

  it('names the repository, the covering connection and the agent first, inside the budget on a full index', () => {
    const long = 'x'.repeat(16);
    const account = {
      profile: 'p',
      actor: long,
      role: 'project-member',
      environments: [],
      unaddressed: null,
    };
    const environment = { name: long, tier: 'production', url: null, testing: null };
    const text = capabilityIndexText({
      projectId: ORVIO,
      audience: 'master',
      guides: agentGuides(),
      holdings: {
        ...NO_HOLDINGS,
        accounts: [account, account, account],
        environments: [environment, environment, environment],
        secrets: [long, long, long],
        strayTestSecrets: [long, long, long],
        boxes: (['browser', 'android', 'desktop'] as const).map((mode) => ({
          mode,
          devices: 2,
          online: 1,
        })),
        storeTracks: ORVIO_TRACKS,
        source,
      },
      read: (slug) => `\`forge-runner api guides/${slug}.md\``,
      depth: 2,
    });
    expect(text).toContain(
      `- Source: no binding for ${source.repository}; connection ${ORVIO} covers it`,
    );
    expect(text).toContain('ask project.admin in order: roto (agent), chuongld.');
  });
});

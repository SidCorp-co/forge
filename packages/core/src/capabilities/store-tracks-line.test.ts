// @direct-test-of packages/core/src/capabilities/index-text.ts
// ISS-2341 criteria 3 and 4, replayed on the Orvio case (FB-1700): with Orvio 1.0.2 recorded on Play
// production since 2026-12-14, the index a master's orientation and a room's brief both carry says it is
// public, names the door to read every track, and teaches reading it before calling a build unreleased
// or asking for a promotion. A project that records no store track carries no line.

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
      expect(text).toMatch(
        /public is released; read before calling a build unreleased or asking a promotion/,
      );
      expect(text.length).toBeLessThanOrEqual(CAPABILITY_INDEX_MAX_CHARS);
    });
  }

  it('names public tracks before the rest, counting what it does not name', () => {
    const line = storeTracksLine(ORVIO_TRACKS, 'master') ?? '';
    expect(line.indexOf('Orvio play production')).toBeLessThan(line.indexOf('and 2 more'));
    expect(line).not.toContain('internal');
    expect(line).toContain('→ GET projects/:id/store-tracks');
  });

  it('points a room agent at its releases read, never a REST path', () => {
    const line = storeTracksLine(ORVIO_TRACKS, 'room') ?? '';
    expect(line).toContain('support.releases');
    expect(line).not.toContain('projects/');
  });

  it('carries no line for a project that records no store track', () => {
    expect(storeTracksLine([], 'master')).toBeNull();
    expect(indexFor('master').replace(/- Store tracks.*\n?/, '')).not.toContain('Store tracks');
    expect(
      capabilityIndexText({
        projectId: ORVIO,
        audience: 'master',
        guides: agentGuides(),
        holdings: NO_HOLDINGS,
        read: (s) => s,
        depth: 2,
      }),
    ).not.toContain('Store tracks');
  });
});

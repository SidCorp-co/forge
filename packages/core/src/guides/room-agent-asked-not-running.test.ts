// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// ISS-1502 (FB-887, L-189): three room replies failed audit by telling an act asked for ("the master
// is deploying", a sync "running") as an act running. The room agent's guide, Answering section, says
// a request is told as asked, and running or deployed only from a read of this turn.

import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { getGuide } from './registry.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = getGuide('room-agent');
const prose = (guide ? servedGuideBody(guide) : '').split(/\s+/).join(' ');

describe('the room agent never tells an act asked for as an act running (ISS-1502, L-189)', () => {
  it('holds a requested deploy, sync or run to "asked" until a read of this turn says running', () => {
    expect(prose).toContain('An act asked for is not an act running');
    expect(prose).toContain('is said as asked, never as "is deploying", "is running" or "is live"');
    expect(prose).toContain(
      "running, deployed or on production is said only from a read of this turn or the act's own answer",
    );
  });
});

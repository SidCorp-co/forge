// @direct-test-of packages/core/src/mcp/door-catalog.ts
// @direct-test-of packages/core/src/security/cards.ts
// 2026-12-24: int-6 put two security READ routes on REST cards; `carded` refuses a card for a door
// that is no MCP action or REST write, and the app threw at boot, so core crash-looped and nothing
// built the catalog from the real registry before the deploy. This builds it exactly as boot does.
import { expect, it } from 'vitest';
import { servedDoorCatalog } from './door-catalog.js';
import { REST_CARDS } from './rest-cards.js';

it('the door catalog builds from the real registry and the REST cards, as boot does', () => {
  expect(() => servedDoorCatalog()).not.toThrow();
});

// ISS-2288 c140: a read with a card is a door, so the card page serves it rather than refusing at boot
it('a REST card for a read route is a door of the catalog boot builds', () => {
  const reads = REST_CARDS.map((c) => c.id).filter((id) => id.startsWith('GET '));
  expect(reads).toContain('GET /api/projects/:id/support/master-posts/threads/:thread/images');
  const doors = new Set(servedDoorCatalog().doors.map((d) => d.id));
  expect(reads.filter((id) => !doors.has(id))).toEqual([]);
});

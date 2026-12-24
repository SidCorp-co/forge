// @direct-test-of packages/core/src/route-registry.ts
// @direct-test-of packages/core/src/mcp/door-catalog.ts
// @direct-test-of packages/core/src/mcp/rest-cards.ts
// @direct-test-of packages/core/src/outbox-consumers.ts
// @direct-test-of packages/core/src/timer-registry.ts
// @direct-test-of packages/core/src/index.ts
// Any module's cards, routes, outbox consumers or timers can break boot, so every core source selects it
// when its text names one (a card, a route mount, a consumer, a timer):
// @direct-test-of packages/core/src/
// @direct-test-when \bCapabilityCard\b|_CARDS\b|\bcards?\s*[:=]|\bnew Hono\b|\bregister[A-Z]\w+\(|\bTimer\b|\bkind:\s*'(?:cluster|node)'
// 2026-12-24 (ISS-2147): a card naming a GET threw at boot and core crash-looped, because no test ran
// the module graph boot runs. This imports the real index (every port provided, every route mounted,
// with no database connection made) and runs the boot-time builders that throw on a broken invariant.
import { expect, it } from 'vitest';
import { app } from './index.js';
import { servedDoorCatalog } from './mcp/index.js';
import { registerOutboxConsumers } from './outbox-consumers.js';
import { coreTimers } from './timer-registry.js';

it('the real app mounts every module route at import, as boot does', () => {
  expect(app.routes.length).toBeGreaterThan(100);
});

it('the served door catalog builds from the real registry and cards', () => {
  expect(() => servedDoorCatalog()).not.toThrow();
});

it('every outbox consumer registers under a name the contracts declare', () => {
  expect(() => registerOutboxConsumers()).not.toThrow();
});

it('the timer registry builds', () => {
  expect(() => coreTimers()).not.toThrow();
});

// the venue re-delivery sweep posted raw stale questions to a room on a */5 tick (ISS-2228): no timer runs it
it('the timer registry holds no venue-redelivery timer', () => {
  expect(coreTimers().map((t) => t.name)).not.toContain('venue-redelivery');
});

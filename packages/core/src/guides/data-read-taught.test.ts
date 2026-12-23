// @direct-test-of packages/core/src/guides/catalog.ts
// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/data-read-cards.ts
// ISS-1847 c10 (AdminHub room, 2026-12-23 02:07Z): a room's agent told customer support its project has no
// production read path. The guide it reads now carries the read, what it takes and what a failed read is not.
import { expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

it('the room guide teaches the typed read, its three names, and that a failed one is no all-clear', () => {
  const guide = guideAsRead('room-agent');
  const prose = (guide ? guideWithCards(guide) : '').split(/\s+/).join(' ');
  for (const said of [
    '### `support.data_read`',
    'read: site_status, site: its name or id',
    'read: site_orders, site: <id>',
    'read: system_alerts',
    'is never “the site is fine”',
    'SERVER_DATA_READ_UNLISTED',
  ])
    expect(prose, said).toContain(said);
});

// @direct-test-of packages/core/src/prompt/checkout-orientation.ts
// @direct-test-of packages/core/drizzle/migrations/0853_the_agent_setup_guide_says_which_sessions_reach_the_project_over_rest.sql
// FB-1457: both pages sent a reader to `forge-runner api` with no condition, and a session the box had
// not started for the project was refused on the box's shared token.

import { describe, expect, it } from 'vitest';
import { servedWhole } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { checkoutOrientation } from '../prompt/checkout-orientation.js';
import { guideRoutes } from './routes.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const says = (text: string) => {
  const prose = text.replace(/\s+/g, ' ');
  expect(prose).toContain('only in a session the box started for');
  expect(prose).toContain('the box\'s shared token');
  expect(prose).toContain('`forge-cli.json` in `$FORGE_BORROW_FROM`, or use the Forge connection');
  expect(prose).toContain('`.mcp.json`');
};

describe('which sessions reach the project over REST (FB-1457)', () => {
  it('is said on the page written into a checkout', () => {
    says(checkoutOrientation('p', 'demo', { entries: [], lessons: [], guides: [] } as never));
  });

  it('is said by the served agent-setup guide', async () => {
    says(await servedWhole((path) => guideRoutes.request(path), 'agent-setup'));
  });
});

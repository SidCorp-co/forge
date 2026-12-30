// @direct-test-of packages/core/src/prompt/checkout-orientation.ts
// @direct-test-of packages/core/drizzle/migrations/0853_the_agent_setup_guide_says_which_sessions_reach_the_project_over_rest.sql

// FB-1457: both pages sent a reader to `forge-runner api` whatever session it was read in.

import { describe, expect, it } from 'vitest';
import { servedWhole } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { checkoutOrientation } from '../prompt/checkout-orientation.js';
import { guideRoutes } from './routes.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const prose = (text: string) => text.replace(/\s+/g, ' ');

describe('which sessions reach the project over REST (FB-1457)', () => {
  it('is said on the page written into a checkout', async () => {
    const page = await checkoutOrientation('p', 'demo', {
      entries: [],
      lessons: [],
      guides: [],
    } as never);
    expect(prose(page)).toContain(
      'In a session the box started for it, use `forge-runner api <path>` (REST) or `forge`; else the Forge server in `.mcp.json`',
    );
  });

  it('is said by the served agent-setup guide, with the checkout credential', async () => {
    const guide = prose(await servedWhole((path) => guideRoutes.request(path), 'agent-setup'));
    expect(guide).toContain('only in a session the box started for that project');
    expect(guide).toContain("the box's shared token");
    expect(guide).toContain(
      '`forge-cli.json` in `$FORGE_BORROW_FROM`, or use the Forge connection',
    );
  });
});

// @direct-test-of packages/core/src/support/rest-cards.ts
// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
import { supportMasterTellRequestSchema } from '@forge/contracts/support-master-tell';
import { describe, expect, it } from 'vitest';
import { servedWhole } from '../../tests/helpers/room-agent-guide.fixture.js';
import { guideRoutes } from '../guides/routes.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { SUPPORT_REST_CARDS } from './rest-cards.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

// ISS-1612 (absorbed by ISS-1717): the master-tells door says what an attachment does, so a master
// never expects a file in the room thread that only reaches the agent.
describe('the master-tells door says what an attachment does (ISS-1612)', () => {
  const ATTACHMENT_RULE = 'an attachment is handed to the room agent, not posted in the thread';

  it('names it on the card the master reads, with who uploads it', () => {
    const card = JSON.stringify(SUPPORT_REST_CARDS['POST /api/projects/:id/support/master-tells']);
    expect(
      card.toLowerCase(),
      'rule: master-tells card says an attachment reaches the agent',
    ).toContain(ATTACHMENT_RULE);
    expect(card).toContain('you upload it first');
  });

  it("names it on the field's own description", () => {
    const shape = supportMasterTellRequestSchema.shape.attachments;
    expect(shape?.description).toContain(ATTACHMENT_RULE);
  });

  it("repeats it once in the master guide's section on telling a room", async () => {
    const text = await servedWhole((path) => guideRoutes.request(path), 'forge-master');
    expect(text, 'rule: master guide says an attachment reaches the agent').toContain(
      ATTACHMENT_RULE,
    );
    expect(text.split(ATTACHMENT_RULE).length - 1).toBe(1);
  });
});

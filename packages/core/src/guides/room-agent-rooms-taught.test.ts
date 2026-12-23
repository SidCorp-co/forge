// @direct-test-of packages/core/drizzle/migrations/0767_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/room-cards.ts
import { describe, expect, it } from 'vitest';
import { guideWithCards, ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

// ISS-1607: a cold start hands a room agent 8 threads of 12 lines; the rest of its project's bound
// rooms and cases is read and searched through the acts it already holds, and the served guide
// teaches the verbs, or an agent asks a person to say again what a sibling room already holds.
describe('the served room-agent guide teaches reading and searching the project rooms and cases', () => {
  const served = () => guideWithCards(ROOM_AGENT_GUIDE).split(/\s+/).join(' ');

  it('teaches the search verbs over rooms and cases', () => {
    expect(served()).toContain("support.search { query, in: 'rooms' }");
    expect(served()).toContain("support.search { query, in: 'cases' }");
  });

  it('teaches reading a hit: a thread of another bound room, and how many lines', () => {
    expect(served()).toContain('support.thread { thread, room, lines }');
  });

  it('says the reach is the project: another project, or the owner technical channel, is refused', () => {
    expect(served()).toContain("your own project's groups and cases only");
  });
});

// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/src/support/edit-cards.ts
import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { SUPPORT_EDIT_WINDOW_MINUTES } from '../support/edit-tool.js';
import { ROOM_AGENT_GUIDE } from './room-agent-guide.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

// ISS-1588 c2 (judge, served build 4219f0581d): the edit window was only in the bot's tool
// description; the served room-agent guide rendered 37 support.* cards and not support.edit.
describe('the served room-agent guide teaches the edit window', () => {
  it('lists support.edit among the doors it acts through', () => {
    expect(ROOM_AGENT_GUIDE.doors).toContain('support.edit');
  });
  it('carries the card sentence: own latest post, the window, never new facts, new facts a new post', () => {
    const served = servedGuideBody(ROOM_AGENT_GUIDE).split(/\s+/).join(' ');
    expect(served).toContain(
      `An edit corrects only your own most recent post, within ${SUPPORT_EDIT_WINDOW_MINUTES} minutes of posting it, and never carries new facts`,
    );
    expect(served).toContain('anything new, such as the facts of a tell, is a new post');
  });
});

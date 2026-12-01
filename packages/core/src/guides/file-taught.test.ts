// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/src/support/file-cards.ts
// ISS-1512 (FB-894, SidCRM room 2026-12-01): four uploads were answered as received while nothing
// could open or attach them. The room guide and the attach_file card say what to do with a file the
// agent cannot read or attach: say so, never that it was received, never fetch its link.
import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { getGuide } from './registry.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = getGuide('room-agent');
const prose = (guide ? servedGuideBody(guide) : '').split(/\s+/).join(' ');

describe('a room agent is taught what to do with an upload it cannot read or attach', () => {
  it('the guide names the files head, forbids fetching the link and an answer of received, and the card follows', () => {
    for (const said of [
      'A head naming `files` carries uploads that are not pictures',
      'its link answers 403 to you, so never fetch it yourself',
      'Attach it where it belongs with support.attach_file { message, n, attachTo }',
      'never say you received or took it, and never that it was handed on',
      '### `support.attach_file`',
      'Telling the person their file was received when no act attached it',
    ]) {
      expect(prose, said).toContain(said);
    }
  });
});

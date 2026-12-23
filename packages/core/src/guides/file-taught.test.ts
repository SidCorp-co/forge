// @direct-test-of packages/core/drizzle/migrations/0767_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/file-cards.ts
// ISS-1514: the read act is named beside attach. ISS-1512 (FB-894, SidCRM room 2026-12-01): four uploads were answered as received while nothing
// could open or attach them. The room guide and the attach_file card say what to do with a file the
// agent cannot read or attach: say so, never that it was received, never fetch its link.
import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = guideAsRead('room-agent');
const prose = (guide ? guideWithCards(guide) : '').split(/\s+/).join(' ');

describe('a room agent is taught what to do with an upload it cannot read or attach', () => {
  it('the guide names the files head, forbids fetching the link and an answer of received, and the card follows', () => {
    for (const said of [
      'A head naming `files` carries uploads that are not pictures',
      'its link answers 403 to you, so never fetch it yourself',
      'Read a docx, pdf or text file with support.file_text { message, n } before you answer about it',
      'attach it where it belongs with support.attach_file { message, n, attachTo }',
      'never say you received or took it, never answer about a file you did not read, and never that it was handed on',
      "You cannot post a PDF or a guide file into a users' room",
      '### `support.file_text`',
      '### `support.attach_file`',
      '(support.file_text reads it)',
      'a message that held a filtered secret is refused for both acts',
      'Answering about a file you were handed without reading it with support.file_text',
      'Telling the person their file was received when no act attached it',
    ]) {
      expect(prose, said).toContain(said);
    }
  });
});

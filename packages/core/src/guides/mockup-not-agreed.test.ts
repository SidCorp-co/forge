import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';

// at load: a describe reads its guide served while the suite is collected
provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const prose = (slug: string) => {
  const guide = guideAsRead(slug);
  return (guide ? guideWithCards(guide) : '').split(/\s+/).join(' ');
};

describe('a behaviour a mockup draws and no criterion states is not yet agreed (ISS-1511)', () => {
  // sid-growth L-1 (FB-893): a confirm box, a preview column and a filter read off a mockup were
  // built as agreed when no requirement criterion stated them
  it('the mockups guide sends it to the requirement as a revision first, built to once agreed', () => {
    expect(prose('mockups')).toContain(
      'so the person tries it, not code. What they accept is what a requirement criterion states: a behaviour the mockup draws that no criterion states is not yet agreed, so it goes to the requirement as a revision first and is built to only once agreed.',
    );
  });

  it('the mockups guide no longer says the person agrees on the mockup', () => {
    expect(prose('mockups')).not.toContain('so the person agrees on it');
  });

  it('the issue-writing guide takes a design element no criterion states to the requirement first', async () => {
    const guide = guideAsRead('writing-an-issue');
    const body = (guide ? guideWithCards(guide) : '').split(/\s+/).join(' ');
    expect(body).toContain(
      'takes to the requirement first any element no requirement criterion states',
    );
  });
});

describe('a client-facing design file is a comparison sheet read at a glance (ISS-1574, FB-917 L-246)', () => {
  // each sentence pinned: removing it turns its test red
  const lines = [
    'Lay the distinct options out side by side on one comparison sheet, never one per page or in a stack the client scrolls through.',
    'Label each option once, with its letter or name, in the same place on every one.',
    'Keep what tells the options apart and cut every explaining sentence',
    'Export the comparison sheet at the size it is drawn, at 2x or the source resolution, never scaled down or cropped.',
    'When the person corrects the file, change it and send the new one; never repeat the earlier reply.',
    'review the design the message refers to and the current thread, keep the homepage the client already approved, and answer the design request that was made.',
    'Give the PDF a white background, draw a phone as a realistic phone frame, and make the send button ("Gửi khách") small, never the loudest thing on the page.', // i18n-allow: the button's own label
    'say whether you send one three-column PDF or separately named files in a ZIP, as the person requested.',
    "Judge readability on the rendered workflow, mockup or short PDF, not on the guide's checks alone.",
  ];
  it.each(lines)('the mockups guide teaches: %s', (line) => {
    expect(prose('mockups')).toContain(line);
  });
});

describe("the mockups guide leads an MCP client to a mockup's content (ISS-2289 c97, FB-1766)", () => {
  it('serves the mockup_content card and a mockup_get card that sends the content there', () => {
    const guide = prose('mockups');
    expect(guide).toContain('Reads the content of a mockup (MK-n)');
    expect(guide).toContain('its content is mockup_content’s, as its url opens only on the web');
    expect(guide).not.toContain('its content is at the url it names');
  });
});

// @direct-test-of packages/core/drizzle/migrations/1006_a_desktop_box_display_refuses_a_connection_opened_while_held_naming_the_hold.sql
// An X tool on a held desktop box met a bare BadAccess and never the hold's name (ISS-2284 c2).
import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { BOX_CARDS } from '../boxes/tool.js';

const flat = (s: string) => s.split(/\s+/).join(' ');

describe('a held desktop display is taught by its refusal (ISS-2284 c2)', () => {
  it('the boxes guide says a new X connection is refused naming BOX_HELD_BY_PERSON', () => {
    const boxes = flat(seededTeaching().get('guide-boxes')?.body ?? '');
    expect(boxes).toContain('a new X connection fails at once');
    expect(boxes).toContain('`connection ... refused by server` followed by `BOX_HELD_BY_PERSON`');
    expect(boxes).toContain("Read a held desktop with act's `snapshot` or `screenshot`");
  });

  it('the attach card says the same where an agent reads it', () => {
    const desktop = BOX_CARDS.attach.situations.find((s) => s.when.includes('desktop'));
    expect(desktop?.watch).toContain('new X connection is refused naming BOX_HELD_BY_PERSON');
  });
});

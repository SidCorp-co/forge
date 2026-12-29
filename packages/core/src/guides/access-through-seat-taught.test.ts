// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/drizzle/migrations/0811_the_master_guide_main_page_says_an_access_goes_to_its_seat_before_a_person.sql
// @direct-test-of packages/core/drizzle/migrations/0904_a_sensitive_value_takes_no_approval_step.sql
// @direct-test-of packages/core/drizzle/migrations/0910_the_master_access_guide_reads_writes_before_asking_for_a_grant.sql
// @direct-test-of packages/core/src/masters/pass-order.ts
// ISS-1830 (REQ-129): a bot or master lacking an access tries the seat holding it before telling a person "cannot".
import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { DIRECT_NUDGE, NUDGE } from '../masters/pass-order.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const flat = (text: string) => text.split(/\s+/).join(' ');
const read = (slug: string) => {
  const g = guideAsRead(slug);
  return flat(g ? guideWithCards(g) : '');
};

describe('an access you lack is tried through its seat, and the raise names the refusal (ISS-1830)', () => {
  it('room agent: the case goes to the seat first, and the raise names what it refused', () => {
    const p = read('room-agent');
    expect(p).toContain('the case goes first to the seat that holds the access');
    expect(p).toContain('naming exactly what that seat refused');
  });
  it('master: proposes on its own target, tries the other seat, and raises naming the refusal', () => {
    const p = read('forge-master');
    expect(p).toContain(
      'An access you lack is tried through the seat that holds it before you tell a person you cannot',
    );
    expect(p).toContain('say in that raise exactly what the seat refused');
  });
  it('master: the direct dev write leads, names the door and the issue that records it (ISS-1831)', () => {
    const p = read('forge-master');
    expect(p).toContain('you write the variable yourself');
    expect(p).toContain('POST projects/<projectId>/variables');
    expect(p).toContain('issue: "ISS-n"');
    expect(p).toContain('notes it on that issue');
    expect(p).toContain(
      'Before you ask anyone for a grant to store a value, a test login say, read `writes` on that list',
    );
    expect(p.indexOf('you write the variable yourself')).toBeLessThan(
      p.indexOf('propose it at `projects/<projectId>/variables/proposals`'),
    );
  });
  it('master: the main page and every pass say it, not only the access page read on demand', () => {
    const main = flat(seededTeaching().get('guide-forge-master')?.body ?? '');
    expect(main).toContain(
      'An access, key or setting you lack is asked of the seat that holds it before any person.',
    );
    expect(main).toContain('a key a person already gave is held');
    expect(main).toContain('only after that seat refused, saying exactly what it refused');
    for (const pass of [NUDGE, DIRECT_NUDGE]) {
      expect(flat(pass)).toContain(
        'lacking an access, key or setting, go to the seat holding it before any person',
      );
    }
  });
});

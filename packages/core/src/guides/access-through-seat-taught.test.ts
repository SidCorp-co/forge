// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/src/guides/master-guide.ts
// ISS-1830 (REQ-129): a bot or master that lacks an access tries the seat that holds it through a
// case before it tells a person "cannot", and names what that seat refused when it raises one.
import { describe, expect, it } from 'vitest';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const flat = (text: string) => text.split(/\s+/).join(' ');
const read = (slug: string) => {
  const g = guideAsRead(slug);
  return flat(g ? servedGuideBody(g) : '');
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
    expect(p.indexOf('you write the variable yourself')).toBeLessThan(
      p.indexOf('you propose and a holder of env.manage approves'),
    );
  });
});

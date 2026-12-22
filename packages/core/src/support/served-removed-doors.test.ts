// @direct-test-of packages/core/src/support/sheet-cards.ts
// @direct-test-of packages/core/src/support/keep-moving.ts
// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// ISS-1536 c5 (judge k919a): the served room-agent guide still told the agent "ask with support.ask_master
// to have it enabled", a door removed in phase 5. No text a model reads (a guide, a card, a refusal, the
// opening) may name a removed door but the one refusal that tells a caller of it where it went.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { servedGuideBody } from '../guides/served.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { agentOpening } from './prompt.js';
import { ROOM_ACT_CARDS } from './room-cards.js';
import { SYSTEM_ACT_CARDS } from './system-cards.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const REMOVED =
  /ask_master|raise_owed|support_master_asks|support\.in_flight|\bin_flight\b.*support/;
/** The one file that names them: it answers a caller of a removed door with the door that serves it now. */
const ALLOWED_SOURCE = new Set(['removed-doors.ts']);

const sources = (dir: string) =>
  readdirSync(new URL(dir, import.meta.url))
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !ALLOWED_SOURCE.has(f))
    .map((f) => ({
      file: `${dir}${f}`,
      text: readFileSync(new URL(`${dir}${f}`, import.meta.url), 'utf8'),
    }));

describe('no served text names a removed door (ISS-1536)', () => {
  it('the room-agent and master guides, the cards and the opening name none', () => {
    const served = [
      ...['room-agent', 'master'].map((g) => {
        const guide = guideAsRead(g);
        return guide ? servedGuideBody(guide) : '';
      }),
      JSON.stringify(ROOM_ACT_CARDS),
      JSON.stringify(SYSTEM_ACT_CARDS),
      agentOpening({
        projectName: 'P',
        product: null,
        channels: [],
        ownerMode: false,
      } as Parameters<typeof agentOpening>[0]),
    ].join('\n');
    expect(served.match(REMOVED)).toBeNull();
  });

  it('no source of support or the guides carries one in a string a model reads', () => {
    const named = [...sources('./'), ...sources('../guides/')]
      .filter((s) => REMOVED.test(s.text))
      .map((s) => s.file);
    expect(named).toEqual([]);
  });

  it('the scan sees one where it is planted', () => {
    expect(REMOVED.test('ask with support.ask_master to have it enabled')).toBe(true);
    expect(REMOVED.test('ask in a case with support.case_say')).toBe(false);
  });
});

// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/src/guides/master-guide.ts
// @direct-test-of packages/core/src/support/master-ask-cards.ts
// ISS-1847 (REQ-126 BC-20..BC-22): a technical question or an alert a room bot receives goes to the
// project's master first, the master checks it against the server catalogue, and the bot asks a
// person only for the decision or permission the master names. Taught, never enforced.
import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { MASTER_ASK_ACT_CARDS } from '../support/master-ask-cards.js';
import { getGuide } from './registry.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const flat = (text: string) => text.split(/\s+/).join(' ');
const read = (slug: string) => {
  const g = getGuide(slug);
  return flat(g ? servedGuideBody(g) : '');
};

describe('a technical question or alert goes to the project master first (ISS-1847)', () => {
  it('room agent: master first, never "who should check", a person only for the named ask', () => {
    const p = read('room-agent');
    expect(p).toContain(
      "goes first to the seat that holds the project's work, before you ask any person",
    );
    expect(p).toContain('never ask a person who should check it');
    expect(p).toContain('a decision, or a permission it lacks');
  });
  it('master: checks the alert against the catalogue through resolve and answers one named ask', () => {
    const p = read('forge-master');
    expect(p).toContain('you check it against the server catalogue before anyone is asked');
    expect(p).toContain('POST projects/<projectId>/servers/resolve');
    expect(p).toContain('ONE named decision, or the ONE named permission you lack');
  });
  it('the master_ask card teaches the alert situation', () => {
    const when = MASTER_ASK_ACT_CARDS.master_ask.situations.map((s) => s.when).join(' ');
    expect(when).toContain('an alert arrives for a project');
  });
});

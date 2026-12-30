// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/conversations/cards.ts
// @direct-test-of packages/core/src/assistant/prompt/layers.ts
import { beforeAll, describe, expect, it } from 'vitest';
import { rocketChatDoorPersona } from '../../src/assistant/door-persona.js';
import { getGuide, wholeGuideText } from '../../src/guides/registry.js';
import { servedGuideBody } from '../../src/guides/served.js';
import { provideDoorCatalog } from '../../src/lib/door-catalog.js';
import { servedDoorCatalog } from '../../src/mcp/door-catalog.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const prose = async (slug: string) => {
  const guide = await getGuide(slug);
  return (guide ? servedGuideBody(guide) : '').split(/\s+/).join(' ');
};

describe('the receiving agent is taught the tree', () => {
  let guide = '';
  let roomAgent = '';
  beforeAll(async () => {
    guide = await prose('channel-tree');
    roomAgent = (await wholeGuideText('room-agent')).split(/\s+/).join(' ');
  });

  it('says to read the message’s branch first and that the agent chooses whether to read another', () => {
    for (const said of [
      'tree/branch?message=<the message id>',
      'the asks still open (`openAsks`) and the decisions that stand (`decisions`)',
      '**You decide whether to read further.**',
      'tree/branch?node=<point>',
      'Nothing in code picks the branch for you.',
    ]) {
      expect(guide, said).toContain(said);
    }
  });

  it('says to look up a precedent before any question, act on a covering one citing it, and ask only for the four things', () => {
    for (const said of [
      'Before any question to a person: look up the precedent',
      "tree/precedents?kind=<the kind of choice>&subject=<the case's words>&person=<who would be asked>",
      'precedent-*',
      'do what it decided, and tell the person the result citing it',
      'do it on your reading of the person, say the assumption in the reply',
      'money, credentials, an irreversible production act or direction',
    ]) {
      expect(guide, said).toContain(said);
    }
  });

  it('says closed points leave the default read, come back on request, and an ask waiting on a person never archives', () => {
    for (const said of [
      'After one idle week it leaves',
      '`?archived=include`',
      'Archiving deletes nothing and touches no decision',
      'A point an ask still waits on is never archived.',
      'its branch path, the open asks, the decisions that stand and the precedents that match',
    ]) {
      expect(guide, said).toContain(said);
    }
  });

  it('renders the card of each door beneath the method', () => {
    for (const door of [
      '### `POST /api/conversations/:id/tree/place`',
      '### `POST /api/conversations/:id/tree/asks`',
      '### `POST /api/conversations/:id/tree/nodes/:node/archive`',
    ]) {
      expect(guide, door).toContain(door);
    }
  });

  it('is pointed at from the room door and from the room agent guide', async () => {
    const door = await rocketChatDoorPersona({ projectName: 'Acme', venue: 'in a room' }, {});
    expect(door).toContain('forge guide channel-tree');
    expect(roomAgent).toContain('tree/precedents');
  });
});

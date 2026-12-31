// @direct-test-of packages/core/src/guides/served.ts
import { describe, expect, it } from 'vitest';
import { guideRoutes } from '../guides/routes.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { SUPPORT_REST_CARDS } from './rest-cards.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

// ISS-1568 c2 (judge k923): the card says master-posts holds only until a member writes in
describe('the master-posts card', () => {
  const card = JSON.stringify(SUPPORT_REST_CARDS['POST /api/projects/:id/support/master-posts']);
  // ISS-1523 c3: nothing shown to a person is a path on the box
  it('teaches that a person is shown only what opens in the chat, never a box path', () => {
    expect(card).toContain(
      'Show a person only what opens in the chat: a marked screenshot or a rendered diagram as a picture, never a path, a file:// or a localhost link on this box',
    );
    expect(
      card.replace('never a path, a file:// or a localhost link on this box', ''),
    ).not.toContain('a localhost link on this box');
  });
  // ISS-2397 c16 (FB-1860): GetContent's master posted Galewshot's blog post in its own room
  it("hands another project's post to its master through the handoff door, posting nothing here", () => {
    expect(card).toContain(
      'What another project’s room is to carry (a blog post for its thread) goes to its master through `POST /api/projects/:id/channel/handoffs`',
    );
    expect(card).toContain('you post nothing in your own room');
  });
  it('names the operations-room thread as refused once a member wrote in, and master-tells as the way', () => {
    expect(card).toContain('your project’s own thread of an operations room included');
    expect(card).toContain(
      'master-posts is a team-only report that holds only until a member writes in',
    );
    expect(card).toContain('master-tells is how anything a member reads is told');
  });
});

// ISS-1568 c2 (judge k933b): doors.md lists each situation under the card's own door, so a result,
// an answer, a need or a release told to a room must sit under master-tells / technical-needs.
describe('the served doors.md "For a master" section', () => {
  it('lists no master-posts situation for a result, an answer, a need or a release told to a room', async () => {
    const res = await guideRoutes.request('/guides/doors.md');
    expect(res.status).toBe(200);
    const text = await res.text();
    const master = text.split('## For a master')[1]?.split('\n## ')[0] ?? '';
    const posts = master.split('\n').filter((l) => l.includes('support/master-posts`'));
    const taught = posts.filter((l) =>
      /\b(result|answer|need)\b|release you watched go live/.test(l),
    );
    expect(
      taught,
      `doors.md teaches master-posts for what master-tells takes (ISS-1568 c2): ${taught.join(' | ')}`,
    ).toEqual([]);
    expect(master).toMatch(/release you watched go live[^\n]*support\/master-tells`/);
    expect(master).toMatch(/a need of the owner’s[^\n]*support\/technical-needs`/);
  });
});

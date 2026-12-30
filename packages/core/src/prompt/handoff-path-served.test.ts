// @direct-test-of packages/core/src/prompt/facts/handoff-phrase.ts
// @direct-test-of packages/core/src/prompt/facts/affordance-cards.ts
// @direct-test-of packages/core/src/ecosystem/cards.ts
// @direct-test-of packages/core/src/ecosystem/channel-tool.cards.ts
// FB-1744 c1 (ISS-2285): every text that tells an agent to hand a finding to another project names
// a path core serves, with the agent's own project in it, and where the receiving project's id is
// read. A bare `channel/handoffs` reached `/api/channel/handoffs`, which answers 404.

import { describe, expect, it } from 'vitest';
import { type CatalogDoor, cardText } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { checkoutOrientation } from './checkout-orientation.js';

const OWN = '0c44c0c3-5b7e-4d2a-9f61-3e8a2b7c4d10';
const catalog = servedDoorCatalog();
const card = (id: string) =>
  cardText(catalog.doors.find((d) => d.id === id || d.card?.id === id) as CatalogDoor);

/** Each path a text names ending in `tail`, its project placeholder filled with the agent's own id. */
function pathsTo(text: string, tail: string): string[] {
  const re = new RegExp(`[\\w/:<>{}.-]*${tail.replace(/[/.]/g, '\\$&')}\\b`, 'g');
  return [...text.matchAll(re)].map((m) => {
    const filled = m[0].replace(/<id>|:id|\{id\}/g, OWN).replace(/^\/?(api\/)?/, '');
    return `/api/${filled}`;
  });
}

const TEXTS: [string, () => Promise<string>][] = [
  [
    'the orientation a checkout gets',
    () => checkoutOrientation(OWN, 'forge', { unreadable: 'read' }),
  ],
  [
    'the feedback card, built from the same lines',
    async () => card('POST /api/projects/:id/feedback'),
  ],
  [
    'the comments card, built from the same lines',
    async () => card('POST /api/issues/:id/comments'),
  ],
  ['the handoff card', async () => card('POST /api/projects/:id/channel/handoffs')],
  ['the channel draft card', async () => card('channel.draft')],
];

describe('a text that sends a finding to another project names a served handoff path', () => {
  it.each(TEXTS)('%s', async (_who, read) => {
    const text = (await read()).replace(/\s+/g, ' ');
    const handoffs = pathsTo(text, 'channel/handoffs');
    expect(handoffs.length).toBeGreaterThan(0);
    for (const path of handoffs) {
      expect({ path, served: catalog.servedRoute(`POST ${path}`) }).toEqual({
        path,
        served: 'POST /api/projects/:id/channel/handoffs',
      });
    }
    // where the receiving project's id is read, and that read is served too
    const reads = pathsTo(text, 'ecosystems');
    expect(reads.length).toBeGreaterThan(0);
    for (const path of reads) {
      expect(catalog.servedRoute(`GET ${path}`)).toBe('GET /api/projects/:id/ecosystems');
    }
    expect(text).toContain('peers[].project.id');
  });
});

// @direct-test-of packages/core/src/prompt/facts/handoff-phrase.ts
// @direct-test-of packages/core/src/prompt/facts/affordance-cards.ts
// @direct-test-of packages/core/src/ecosystem/cards.ts
// @direct-test-of packages/core/src/ecosystem/channel-tool.cards.ts
// @direct-test-of packages/core/drizzle/migrations/0984_every_guide_handing_a_finding_on_names_a_served_path_and_the_suggestions_guide_says_what_a_diagnosis_is.sql
// FB-1744 c1: a bare `channel/handoffs` reached `/api/channel/handoffs`, which answers 404.

import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { type CatalogDoor, cardText } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { checkoutOrientation } from './checkout-orientation.js';

const OWN = '0c44c0c3-5b7e-4d2a-9f61-3e8a2b7c4d10';
const catalog = servedDoorCatalog();
const card = (id: string) =>
  cardText(catalog.doors.find((d) => d.id === id || d.card?.id === id) as CatalogDoor);

function pathsTo(text: string, tail: string): string[] {
  const re = new RegExp(`[\\w/:<>{}.-]*${tail.replace(/[/.]/g, '\\$&')}\\b`, 'g');
  return [...text.matchAll(re)].map((m) => {
    const filled = m[0].replace(/<id>|<projectId>|:id|\{id\}/g, OWN).replace(/^\/?(api\/)?/, '');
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
  // ISS-2404 c1: the dispatch and forge-master-intake guides said `…/channel/handoffs` and named no peer id
  ...[...seededTeaching()]
    .filter(([, e]) => e.body.includes('channel/handoffs'))
    .map(([slug, e]): [string, () => Promise<string>] => [`the ${slug} text`, async () => e.body]),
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
    const reads = pathsTo(text, 'ecosystems');
    expect(reads.length).toBeGreaterThan(0);
    for (const path of reads) {
      expect(catalog.servedRoute(`GET ${path}`)).toBe('GET /api/projects/:id/ecosystems');
    }
    expect(text).toContain('peers[].project.id');
  });
});

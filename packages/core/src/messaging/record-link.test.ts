// @direct-test-of packages/core/src/messaging/internal-codes.ts
// @direct-test-of packages/core/src/messaging/text-rules.ts
// @direct-test-of packages/core/src/support/rest-cards.ts
// A refusal that tells a writer to link a record spells this deployment's own address (FB-1440).

import { describe, expect, it, vi } from 'vitest';

const BASE = 'https://forge.example';
const web = vi.hoisted(() => ({ base: undefined as string | undefined }));
vi.mock('../lib/web-base-url.js', () => ({ webBaseUrl: () => web.base }));

import { SUPPORT_REST_CARDS } from '../support/rest-cards.js';
import { internalCodeRefusals, internalCodesIn, keyPrefixesOf } from './internal-codes.js';
import { ISSUE_LINK_SHAPE } from './text-rules.js';

const prefixes = keyPrefixesOf([], []);
const told = (text: string, base: string | undefined) =>
  internalCodeRefusals(text, 'a room', prefixes, base)
    .map((r) => r.shape)
    .join(' ');
const card = () =>
  JSON.stringify(SUPPORT_REST_CARDS['POST /api/projects/:id/support/master-tells']);

describe('a refusal of an internal code names the web address it asks to be linked (ISS-2287 c38)', () => {
  it.each(['ISS-123 is done', 'see /home/dev/shot.png'])('%s', (text) => {
    expect(told(text, BASE)).toContain(`${BASE}/projects/<slug>/issues/<documentId>`);
    expect(told(text, BASE)).not.toContain('<base>');
  });

  it('a link on the printed address passes', () => {
    const link = `[the item](${BASE}/projects/forge/issues/ISS-123)`;
    expect(internalCodesIn(link, prefixes, BASE)).toEqual([]);
  });

  it('says in plain words that no address is set, and prints no placeholder', () => {
    expect(told('ISS-123', undefined)).toContain('no web address set');
    expect(told('ISS-123', undefined)).not.toContain('<base>');
  });
});

describe('the link-shape refusal and the master-tells card name the same address (ISS-2287 c39)', () => {
  it('both carry it, and say so plainly where none is set', () => {
    web.base = BASE;
    expect(ISSUE_LINK_SHAPE.shape).toContain(`${BASE}/projects/<slug>/issues/<documentId>`);
    expect(card()).toContain(`${BASE}/projects/<slug>/issues/<documentId>`);
    web.base = undefined;
    expect(ISSUE_LINK_SHAPE.shape).toContain('no web address set');
    expect(card()).toContain('no web address set');
    expect(card() + ISSUE_LINK_SHAPE.shape).not.toContain('<base>');
  });
});

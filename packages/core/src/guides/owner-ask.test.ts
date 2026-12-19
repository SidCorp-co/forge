// @direct-test-of packages/core/src/guides/owner-ask.ts
// @direct-test-of packages/core/src/guides/registry.ts
// @direct-test-of packages/core/src/guides/product-role-guide.ts
// @direct-test-of packages/core/src/guides/dispatch-guide.ts
// @direct-test-of packages/core/src/prompt/facts/registry.ts
// The texts that list what a person is asked (REQ-133, ISS-1966) list the same cases as the org rule
// decision-authority; a text served with a shorter or different list goes red here naming itself.

import { describe, expect, it } from 'vitest';
import { composeLayers } from '../assistant/prompt/layer.js';
import { METHOD_LAYERS } from '../assistant/prompt/layers.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { renderFact } from '../prompt/facts/registry.js';
import { provideAssistantMethod } from './assistant-method-guide.js';
import { OWNER_ASK_LIST } from './owner-ask.js';
import { guideRoutes } from './routes.js';

provideAssistantMethod(composeLayers(METHOD_LAYERS));
provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const flat = (text: string) => text.replace(/\s+/g, ' ');

async function served(slug: string): Promise<string> {
  const res = await guideRoutes.request(`/guides/${slug}.md`);
  expect(res.status, `guide ${slug} is not served`).toBe(200);
  return flat(await res.text());
}

/** The names of the texts that do not carry the one list. */
function drifted(texts: Record<string, string>): string[] {
  return Object.entries(texts)
    .filter(([, text]) => !text.includes(OWNER_ASK_LIST))
    .map(([name]) => name);
}

describe('every text that lists what a person is asked lists the same cases', () => {
  it('agent-setup, product-role, dispatch and the run instructions carry the one list', async () => {
    const texts = {
      'guides/agent-setup': await served('agent-setup'),
      'guides/product-role': await served('product-role'),
      'guides/dispatch': await served('dispatch'),
      'facts/pipeline-rules': flat(renderFact('pipeline-rules') ?? ''),
    };
    expect(drifted(texts)).toEqual([]);
  });

  it('goes red naming the file when a text lists the cases shorter', () => {
    expect(
      drifted({
        'guides/dispatch': 'He is asked only for money, an irreversible production risk, a grant.',
        'guides/product-role': `a person is asked only for ${OWNER_ASK_LIST}.`,
      }),
    ).toEqual(['guides/dispatch']);
  });
});

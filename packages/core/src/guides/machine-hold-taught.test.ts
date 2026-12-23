// @direct-test-of packages/core/src/guides/machine-hold-rule.ts
// @direct-test-of packages/core/src/guides/boxes-guide.ts
// @direct-test-of packages/core/src/guides/issue-flow-guide.ts
// @direct-test-of packages/core/src/guides/qa-guide.ts

import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { guideRoutes } from './routes.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

describe("the machine's hold is read before the machine is used (ISS-1995)", () => {
  for (const [slug, before] of [
    ['issue-flow', 'One branch, cut from'],
    ['qa', 'Read these before judging anything'],
    ['boxes', 'with the `mode`, the `issueId`'],
  ] as const) {
    it(`${slug} names who holds it, until when and why, ahead of the first use`, async () => {
      const res = await guideRoutes.request(`/guides/${slug}.md`);
      expect(res.status).toBe(200);
      const text = (await res.text()).replace(/\s+/g, ' ');
      const at = text.indexOf('GET /api/projects/:id/machine-holds');
      expect(at, 'the hold read is not named').toBeGreaterThan(-1);
      expect(text).toContain('names who holds a runner box, until when and why');
      expect(at).toBeLessThan(text.indexOf(before));
    });
  }
});

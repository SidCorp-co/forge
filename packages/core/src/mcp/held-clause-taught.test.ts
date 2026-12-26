// @direct-test-of packages/core/src/mcp/requirements-tool.cards.ts
// @direct-test-of packages/core/src/ecosystem/tool.cards.ts
// ISS-1452 (ISS-2286 c2-c4): a requirement and a contract version were written with a behaviour the
// owner had not ruled, as a guess. The served cards an agent reads while writing either say the
// choice is asked once and held back until it is ruled; pinned on the SERVED card text.
import { describe, expect, it } from 'vitest';
import { guideRoutes } from '../guides/routes.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from './door-catalog.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const served = async (door: string) => {
  const res = await guideRoutes.request(`/guides/doors.md?door=${door}`);
  expect(res.status).toBe(200);
  return (await res.text()).replace(/\s+/g, ' ');
};

describe('an unruled choice is asked once and held back (ISS-1452)', () => {
  it.each(['requirements.create', 'requirements.revise'])(
    '%s says the clause waits on the owner’s ruling, asked on the requirement',
    async (door) => {
      expect(await served(door)).toContain(
        'When a criterion turns on a choice the owner has not made: ask it once on the requirement, POST /api/questions with about { requirement: "REQ-n" }, and hold that clause back until it is ruled, never written as a guess.',
      );
    },
  );

  it('ecosystem.contract_version_publish says a version carries only what both sides agreed', async () => {
    expect(await served('ecosystem.contract_version_publish')).toContain(
      'hold that behaviour out of the version and put it to the owner once, POST /api/questions with about { contract: "<project>/<contract>" }; a version carries only the behaviour both sides agreed.',
    );
  });
});

// @direct-test-of packages/core/drizzle/migrations/0860_the_product_debt_guide_names_its_list_and_a_mistaken_build_link_is_removed.sql
// ISS-2336 c7, ISS-2325 c4, ISS-2335 c6: the product debt section names the list read, which designs
// count, what to do with an issue no user sees, and the build-linking step says how a mistaken link goes.
import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';

const flat = (slug: string) => (seededTeaching().get(slug)?.body ?? '').split(/\s+/).join(' ');

describe('the product debt section of the room agent guide', () => {
  const p = flat('guide-room-agent-record');
  it('names the read that lists what the figure counts (ISS-2336 c7)', () => {
    expect(p).toContain('`project.product_debt { projectId }`');
    expect(p).toContain('GET /api/projects/:id/product-debt');
    expect(p, 'the old rule: a link newer than the design').not.toContain(
      'workflows an issue was linked to build and nobody updated since',
    );
    expect(p).toContain('designs a landed issue changed after their last update');
  });
  it('says an issue no user sees is marked, never given a requirement to clear the count (ISS-2325 c4)', () => {
    expect(p).toContain('`PUT /api/issues/:id/user-visible` `{ "userVisible": false }`');
    expect(p).toContain('run: "master"');
    expect(p).toContain('Never draft a requirement only to clear the count.');
  });
  it('clears a mistaken build link by removing it, never by a revision', () => {
    expect(p).toContain(
      '`DELETE /api/projects/:id/workflows/:workflow/builds` `{ issue, reason }`',
    );
  });
});

describe('the workflow-design guide says when and how a mistaken build link is removed (ISS-2335 c6)', () => {
  const p = flat('guide-workflow-design');
  it('names the removal, its record and both refusals', () => {
    expect(p).toContain('A link made by mistake is removed with its reason');
    expect(p).toContain('`DELETE …/workflows/:workflow/builds` `{ issue, reason }`');
    expect(p).toContain('WORKFLOW_BUILD_ALREADY_LINKED');
    expect(p).toContain('WORKFLOW_BUILD_NOT_LINKED');
  });
});

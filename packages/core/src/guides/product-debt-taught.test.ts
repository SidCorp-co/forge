// @direct-test-of packages/core/drizzle/migrations/0860_the_product_debt_guide_names_its_list_and_a_mistaken_build_link_is_removed.sql
// @direct-test-of packages/core/drizzle/migrations/0884_the_product_debt_guide_teaches_handing_the_backfill_to_a_subagent_and_a_design_left_unchanged.sql
// @direct-test-of packages/core/drizzle/migrations/0885_the_product_debt_guide_says_how_a_master_marks_an_issue_that_is_not_parked.sql
// @direct-test-of packages/core/drizzle/migrations/0909_the_product_debt_guide_finds_the_covering_requirement_over_rest_too.sql
// @direct-test-of packages/core/drizzle/migrations/0923_the_product_debt_guide_links_feedback_through_its_issue_and_names_who_retargets.sql
// @direct-test-of packages/core/drizzle/migrations/0958_the_master_marks_a_draft_user_visible_from_its_own_session.sql
// @direct-test-of packages/core/drizzle/migrations/0987_the_product_debt_guide_clears_feedback_by_its_issues_mark.sql
// @direct-test-of packages/core/src/devices/run-requirement.ts
// ISS-2336, ISS-2325, ISS-2335, ISS-2289, ISS-2372, ISS-2406: what the product debt section and the design guides teach.
import { PRODUCT_DEBT_ISSUE_LINK } from '@forge/contracts/product-debt';
import { describe, expect, it } from 'vitest';
import { requirementSubject } from '../devices/run-requirement.js';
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
  it('says which issues the master marks from its own session and how it marks any other (ISS-2325 c6)', () => {
    expect(p).toContain(
      'On a parked issue (`needs_info` or `on_hold`) or a draft, it sends `run: "master"` from its own session, with no run declared over it.',
    );
    expect(p, "a draft is the master's own since ISS-2283 c132").not.toContain('a draft included');
    expect(p).toContain(
      'On any other open issue, it declares a run over it in a role that does not build',
    );
    expect(p).toContain('names that run as `run` in the call, then closes the run');
  });
  it('finds the covering requirement with requirements.similar, over REST too (ISS-2372 c2)', () => {
    expect(p).toContain(
      'requirements.similar { projectId, text } (`POST /api/projects/:id/requirements/similar` `{ text }` over REST',
    );
    expect(p, 'the old step named no action a box run could call').not.toContain(
      '(forge_find requirements)',
    );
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

describe('the product debt section hands the backfill to a subagent (ISS-2289 c86-c92)', () => {
  const p = flat('guide-room-agent-record');
  const DECIDE =
    '`POST /api/projects/:id/workflows/:workflow/design/decision` `{ revision, decision: approve | return, reason? }` (the action `design.design_decide`)';
  it('c86: stale designs go under one design-only issue and one run, closed once approved', () => {
    expect(p).toContain(
      'file one design-only issue for the whole lot, declare one run over it (`--issue`)',
    );
    expect(p).toContain('close it once their revisions are approved (`design_delivered`)');
  });
  it('c86: a run declared over no issue and no requirement is refused pointing at that section', async () => {
    const refusal = await requirementSubject({ projectId: 'p', issueKeys: [] }).catch(
      (e: Error) => e.message,
    );
    expect(refusal).toContain('RUN_SESSION_REFUSED');
    expect(refusal).toContain(
      'the Product debt section of `forge-runner api guides/room-agent-record.md`',
    );
    expect(refusal).toContain('stale designs under one design-only issue');
    expect(refusal).toContain('over the requirements it works, naming its role');
  });
  it('c86, c89: linking and draft requirements are one run over those requirements, naming the role', () => {
    expect(p).toContain(
      'declare one run over those requirements, naming the role that does the work',
    );
    expect(p).toContain('`--requirement REQ-1,REQ-2 --role <role>`');
    expect(p).toContain('checks each draft against the code and brings it to an accepted revision');
  });
  it('c87: where the rules forbid an issue, one run over the linked requirements, a design with none linked first', () => {
    expect(p).toContain("where the project's rules forbid an issue nobody asked for");
    expect(p).toContain(
      'declare one run over the requirements they are linked to, naming the role',
    );
    expect(p).toContain('`POST /api/projects/:id/requirements/:req/workflows` `{ workflowId }`');
  });
  it('c88: names the call that approves or returns a design', () => {
    expect(p).toContain(DECIDE);
    expect(flat('guide-workflow-design-approval')).toContain(DECIDE);
    expect(flat('guide-workflow-design')).toContain(
      '`POST …/workflows/:workflow/design/decision` `{ revision, decision: approve | return, reason? }` (the action `design.design_decide`)',
    );
  });
  it('c90: a design a landed issue left unchanged is recorded so, beside the mistaken build link', () => {
    expect(p).toContain(
      '`POST /api/projects/:id/workflows/:workflow/unchanged` `{ issue, reason }`): it counts that issue alone',
    );
  });
  it('c91: the workflow-design guide says `:workflow` is the flow name or the id', () => {
    expect(flat('guide-workflow-design')).toContain(
      "`:workflow`, here and in every call below, is the design's flow name or its id",
    );
  });
  it('c92: says which issue a design write names in each way', () => {
    expect(p).toContain('name it in `issue` on each design write');
    expect(p).toContain(
      'Each design write names in `issue` the issue its last revision was drawn under, which a write naming none is refused `WORKFLOW_DESIGN_ISSUE_REQUIRED` with',
    );
    expect(p).toContain("Never name an issue linked as the design's build.");
  });
});

describe('the product debt section says who links feedback and how it is handed over (ISS-2286 c84)', () => {
  const p = flat('guide-room-agent-record');
  it('links feedback through its issue, and an item whose issue delivers an agreed requirement is not counted', () => {
    expect(p).toContain(
      'an item about an issue, or carried by one, that delivers an agreed requirement is not counted',
    );
    expect(p).toContain('`POST /api/projects/:id/requirements/:req/issues` `{ issue }`');
  });
  it('feedback whose issue no user sees is cleared by that mark, in the guide and in clear (ISS-2406 c6)', () => {
    const byMark =
      "feedback whose issue no user sees is cleared by that issue's mark, never by linking the issue to a requirement or drafting one only to clear the count";
    expect(p).toContain(byMark);
    expect(p).toContain(
      'once every issue carrying it that is not dropped is so marked: one a user can see, or one not marked, keeps it counted',
    );
    expect(PRODUCT_DEBT_ISSUE_LINK).toContain(byMark);
    expect(PRODUCT_DEBT_ISSUE_LINK).toContain(
      'PUT /api/issues/:id/user-visible { userVisible: false }',
    );
    expect(PRODUCT_DEBT_ISSUE_LINK).toContain(
      'once every issue carrying it that is not dropped is so marked',
    );
  });
  it('a retarget names its holder in clear.heldBy, and a subagent returns it to the master', () => {
    expect(p).toContain(
      'which takes feedback.approve, and its `clear.heldBy` names who holds that',
    );
    expect(p).toContain('from its own pane (seat lead) on a project that is not strict');
    expect(p).toContain('never a run or subagent it dispatched');
    expect(p).toContain('A retarget refused `PERMISSION_FORBIDDEN` is handed over that way');
    expect(p).toContain('returns to the master each feedback item only a retarget links');
  });
});

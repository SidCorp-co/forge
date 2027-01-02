// @direct-test-of packages/core/drizzle/migrations/1015_the_workflow_design_guide_says_a_products_design_never_draws_forge_or_its_agents.sql
// ISS-2431 c5 (ISS-64 c7, FB-13): the guide an agent reads to draw a design keeps development tooling out of it.
import { describe, expect, it } from 'vitest';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';

const guide = (guideAsRead('workflow-design')?.body ?? '').split(/\s+/).join(' ');

describe('the workflow-design guide on what a product design draws', () => {
  it('says Forge, its agents, its runner and its LLM are never part of a product design', () => {
    expect(guide).toContain(
      'Forge, its agents, its runner, a master or a build run, and the LLM behind any of them, are how the product is developed, never part of it.',
    );
  });

  it('leaves Forge to the one project whose product it is', () => {
    expect(guide).toContain('Only a project whose product is Forge draws Forge.');
  });
});

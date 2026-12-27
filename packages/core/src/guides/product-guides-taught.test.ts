// @direct-test-of packages/core/src/knowledge/rule-ledger.ts
// @direct-test-of packages/core/src/knowledge/teaching-seed.fixture.ts
// ISS-2286: the product guides say what their doors expect, read as the newest seeded body.

import { orgKnowledgeWriteSchema } from '@forge/contracts/org-knowledge';
import { parseRuleCard } from '@forge/contracts/rule-card';
import { describe, expect, it } from 'vitest';
import { upsertKnowledgeInputSchema } from '../knowledge/entry-input.js';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';

const seeded = seededTeaching();
const body = (slug: string) => (seeded.get(slug)?.body ?? '').replace(/\s+/g, ' ');

describe('the memory guide teaches the rule card (ISS-1563)', () => {
  const raw = seeded.get('guide-memory-and-knowledge')?.body ?? '';
  const example = () => JSON.parse(raw.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? 'null');

  it('its card example is one the card parser and both knowledge doors take', () => {
    const card = example();
    expect(parseRuleCard(card)).toEqual({ ok: true, card });
    const text = { title: 't', body: 'b', ruleCard: card };
    expect(orgKnowledgeWriteSchema.safeParse(text).success).toBe(true);
    expect(upsertKnowledgeInputSchema.shape).toHaveProperty('ruleCard');
  });

  it('says who cards an organization rule, by which door, without copying it', () => {
    const said = body('guide-memory-and-knowledge');
    expect(said).toContain('carded by an org admin at the organization layer');
    expect(said).toContain('PUT /api/orgs/:orgId/knowledge/<slug>');
    expect(body('guide-forge-master-intake')).toContain(
      'A project `PUT` to that rule’s slug creates a project entry that takes the organization’s rule’s place in this project',
    );
  });
});

describe('a requirement revision is read back before it is proposed (ISS-2053)', () => {
  it.each(['guide-requirement-lifecycle', 'guide-forge-master-intake'])('%s', (slug) => {
    const said = body(slug);
    expect(said).toMatch(/read it back/);
    expect(said).toMatch(/new criterion (goes in without a code|no code)/);
    expect(said).toMatch(/against the accepted design or issue/);
  });
});

describe('the suggestions guide says how a waiting slice is held (FB-1518)', () => {
  it('an accept opens every complete slice, and words hold nothing', () => {
    const said = body('guide-suggestions');
    expect(said).toContain('Accepting a `breakdown` opens every complete slice at once');
    expect(said).toContain('Words in a slice’s description or in the rationale hold nothing');
    expect(said).toContain('leaving that slice out, its BCs listed in `uncovered`');
    expect(said).toContain('`blockedBy`');
    expect(said).toContain('`contractWaits`');
  });
});

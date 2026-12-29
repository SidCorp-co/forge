// @direct-test-of packages/core/src/knowledge/rule-ledger.ts
// @direct-test-of packages/core/src/knowledge/teaching-seed.fixture.ts
// @direct-test-of packages/core/drizzle/migrations/0888_the_suggestion_guides_say_which_suggestions_the_master_decides.sql
// @direct-test-of packages/core/drizzle/migrations/0898_the_suggestion_guides_teach_a_revision_body_and_retargeting_first.sql
// @direct-test-of packages/core/src/feedback/cards.ts
// @direct-test-of packages/core/src/product-door/design-tool.cards.ts
// ISS-2286: the product guides say what their doors expect, read as the newest seeded body.

import { orgKnowledgeWriteSchema } from '@forge/contracts/org-knowledge';
import { parseRuleCard } from '@forge/contracts/rule-card';
import { createSuggestionRequestSchema, SUGGESTION_PAYLOADS } from '@forge/contracts/suggestions';
import { describe, expect, it } from 'vitest';
import { FEEDBACK_REST_CARDS } from '../feedback/cards.js';
import { upsertKnowledgeInputSchema } from '../knowledge/entry-input.js';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { CARDS } from '../product-door/design-tool.cards.js';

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

describe('the guides and cards say which suggestions the master decides, as the doors do (ISS-2095 c29)', () => {
  it('the suggestions guide gives the master a revision_diff outside strict, and nothing else', () => {
    const said = body('guide-suggestions');
    expect(said).toContain("A `revision_diff` is also the project's master's outside strict");
    expect(said).toContain(
      "Under strict, or from a run's or a job's call, that is refused `PERMISSION_FORBIDDEN`",
    );
    expect(said).toContain('the refusal says who holds the act');
    expect(said).toContain("No other kind is the master's");
    expect(said).toContain("the master's seat adds nothing to it");
  });

  it('no triage page says the master accepts or rejects a proposed triage; it routes the item', () => {
    for (const slug of [
      'guide-feedback-triage',
      'guide-feedback-triage-routing',
      'guide-forge-master-intake',
    ]) {
      expect(body(slug)).not.toMatch(
        /accepts? or rejects? (a proposed triage|it\.)|accept or reject a triage/,
      );
    }
    expect(body('guide-feedback-triage-routing')).toContain(
      'the master routes the item, which retires the proposal as stale',
    );
    expect(body('guide-forge-master-intake')).toContain(
      'Route the item yourself, which retires the proposal as stale',
    );
  });

  it('the accept and reject cards say who decides', () => {
    for (const card of [CARDS.suggestion_accept, CARDS.suggestion_reject]) {
      const said = card.practice.join(' ');
      expect(said).toContain('outside strict the project’s master too, for a revision_diff only');
      expect(said).toContain('refused by name, saying who holds the act');
    }
  });
});

// ISS-2349 (FB-1740): the revision_diff body and the retarget before a revision route, where agents read them
describe('the suggestion guide and card show a worked revision_diff body (ISS-2349 c1)', () => {
  const revision = SUGGESTION_PAYLOADS.revision_diff.schema;
  const kept = (criteria: { code?: string }[]) => criteria.filter((c) => c.code).length;

  it('the guide’s worked body is one the suggestions door takes, the whole list with codes on kept ones', () => {
    const raw = seeded.get('guide-suggestions')?.body ?? '';
    const block = raw.match(
      /### A revision_diff payload, worked[\s\S]*?```json\n([\s\S]*?)\n```/,
    )?.[1];
    const call = JSON.parse(block ?? 'null');
    expect(createSuggestionRequestSchema.safeParse(call).success).toBe(true);
    expect(revision.safeParse(call.payload).success).toBe(true);
    expect(Object.keys(call.payload)).toEqual(['reason', 'changeSummary', 'criteria']);
    expect(kept(call.payload.criteria)).toBe(2);
    expect(call.payload.criteria.length).toBe(3);
    expect(body('guide-suggestions')).toContain('`criteria` as the **whole** list');
  });

  it('the suggestion_create card carries a worked body that parses, beside its breakdown example', () => {
    const said = CARDS.suggestion_create.situations.map((x) => x.do).join('\n');
    const payload = JSON.parse(said.match(/Worked: (\{.*\})$/m)?.[1] ?? 'null');
    expect(revision.safeParse(payload).success).toBe(true);
    expect(kept(payload.criteria)).toBe(2);
    expect(CARDS.suggestion_create.example.body.kind).toBe('breakdown');
  });
});

describe('the triage page and card say to retarget before a revision route (ISS-2349 c2, c5)', () => {
  const call = 'POST /api/projects/:id/feedback/:fb/retarget';

  it('the routing page says it at the revision route', () => {
    const said = body('guide-feedback-triage-routing');
    expect(said).toContain('**Retarget before a revision route.**');
    expect(said).toContain(`retargeted to that requirement first (\`${call}\``);
    expect(said).toContain('the requirement is set by retargeting');
    expect(said).toContain('`new_requirement` only where no agreed requirement covers it');
  });

  it('the triage card says it at its revision situation', () => {
    const card = FEEDBACK_REST_CARDS['POST /api/projects/:id/feedback/:fb/triage'];
    const revision = card.situations.find((x) => x.do.includes('route revision'));
    expect(revision?.do).toMatch(/^retarget the item to that requirement first/);
    expect(revision?.do).toContain(call);
  });
});

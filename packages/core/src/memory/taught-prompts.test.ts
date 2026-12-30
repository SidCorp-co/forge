// @direct-test-of packages/core/src/memory/extraction.ts
// @direct-test-of packages/core/src/memory/consolidation.ts
// @direct-test-of packages/core/src/memory/reconcile.ts
// @direct-test-of packages/core/src/support/case-reuse.ts
// @direct-test-of packages/core/drizzle/migrations/0946_the_memory_prompts_and_the_case_brief_are_taught_from_knowledge.sql
// REQ-140 BC-1 (ISS-2286 c19): what the memory models are asked, and the weekly case brief, are
// taught texts a knowledge write changes, read by slug with every placeholder their caller fills.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { taughtBody } from '../knowledge/index.js';
import { forgetTeaching, provideTeachingReader } from '../knowledge/teaching.js';
import { seededReader, seededTeaching } from '../knowledge/teaching-seed.fixture.js';

const MIGRATION = '0946_the_memory_prompts_and_the_case_brief_are_taught_from_knowledge';

const FILLED = {
  'memory-extraction-prompt': ['MAX_FACTS', 'existing_memories', 'issue_title', 'comments'],
  'memory-consolidation-prompt': [
    'MAX_CREATES',
    'MAX_UPDATES',
    'MAX_ARCHIVES',
    'memories',
    'recent_comments',
    'status_changes',
    'reopen_cycles',
  ],
  'memory-reconcile-prompt': ['issue_ref', 'release_summary', 'release_text', 'candidates'],
  'case-consolidation-brief': [],
} as const;

beforeEach(() => {
  forgetTeaching();
  provideTeachingReader(seededReader);
});
afterEach(() => provideTeachingReader(null));

describe('the memory prompts and the case brief are taught texts', () => {
  it('are seeded by their migration, each slug once', () => {
    const seeded = seededTeaching(MIGRATION);
    for (const slug of Object.keys(FILLED)) expect(seeded.get(slug)?.body, slug).toBeTruthy();
  });

  it.each(Object.entries(FILLED))(
    '%s leaves no placeholder its caller names unfilled',
    async (slug, names) => {
      const values = Object.fromEntries(names.map((n) => [n, `<${n}>`]));
      const body = await taughtBody(slug, values);
      for (const n of names) {
        expect(body, `${slug} lost {${n}}`).toContain(`<${n}>`);
        expect(body).not.toContain(`{${n}}`);
      }
    },
  );

  it('tells the steward to keep the confirmed case and never touch a precedent', async () => {
    const brief = await taughtBody('case-consolidation-brief');
    expect(brief).toContain('carries the `[reusable:` line');
    expect(brief).toContain('never touch a `precedent-` rule');
  });
});

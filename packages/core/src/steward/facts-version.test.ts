// ISS-1044: the steward's facts version moves when what a gateway act is told moves, or when the
// revision naming a rewording outside those methods does, and holds otherwise, so a note written
// under it reads stale exactly when core has reworded what it states.
//
// @direct-test-of packages/core/src/steward/facts-version.ts
// @direct-test-of packages/core/drizzle/migrations/0926_the_release_and_steward_prompts_are_taught_from_knowledge.sql

import { afterEach, describe, expect, it } from 'vitest';
import { provideTeachingReader } from '../knowledge/teaching.js';
import { seededReader, seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import {
  factsVersionOf,
  gatewayMethods,
  STEWARD_FACTS_REVISION,
  stewardFactsVersion,
} from './facts-version.js';
import { actPrompt } from './prompts.js';

afterEach(() => provideTeachingReader(seededReader));

describe("the steward's facts version (ISS-1044)", () => {
  it('is one digest of the revision and every gateway method, the same on every read (happy)', async () => {
    const now = await stewardFactsVersion();
    expect(now).toMatch(/^[0-9a-f]{16}$/);
    expect(await stewardFactsVersion()).toBe(now);
    expect(factsVersionOf(STEWARD_FACTS_REVISION, await gatewayMethods())).toBe(now);
  });

  it('moves when a gateway method is reworded, or the revision is (the business rule)', async () => {
    const methods = await gatewayMethods();
    const now = factsVersionOf(STEWARD_FACTS_REVISION, methods);
    const reworded = methods.map((m, i) => (i === 0 ? `${m} Reworded.` : m));
    expect(factsVersionOf(STEWARD_FACTS_REVISION, reworded)).not.toBe(now);
    expect(factsVersionOf(`${STEWARD_FACTS_REVISION}+1`, methods)).not.toBe(now);
  });

  it('moves when a gateway method is rewritten in knowledge, with no core change', async () => {
    const was = await stewardFactsVersion();
    const entries = new Map(seededTeaching());
    const note = entries.get('steward-act-note');
    if (!note) throw new Error('steward-act-note is not seeded');
    entries.set('steward-act-note', { ...note, body: `${note.body} Reworded.`, version: 2 });
    provideTeachingReader(async (t) => (t.orgId === null ? { id: 'edited', entries } : undefined));
    expect(await actPrompt('note')).toContain('Write nothing else. Reworded.');
    expect(await stewardFactsVersion()).not.toBe(was);
  });

  it("reads the output check's method, which ISS-1035 and ISS-1040 reworded, and no runner job's (boundary)", async () => {
    const methods = await gatewayMethods();
    expect(methods).toContain(await actPrompt('output_check'));
    expect(methods).not.toContain(await actPrompt('triage_draft'));
    expect(methods).not.toContain(await actPrompt('release_followthrough'));
  });

  it('keeps the methods apart, so moving words between two is a change (edge)', () => {
    expect(factsVersionOf('r', ['ab', 'c'])).not.toBe(factsVersionOf('r', ['a', 'bc']));
  });
});

// @direct-test-of packages/core/src/prompt/facts/registry.ts
// @direct-test-of packages/core/src/prompt/facts/drive-rules.ts
// @direct-test-of packages/core/src/prompt/facts/mandatory-blocks.ts
// @direct-test-of packages/core/src/prompt/facts/environment-keys.ts
// @direct-test-of packages/core/src/prompt/facts/integration-facts.ts
// @direct-test-of packages/core/src/prompt/facts/invariant-set.ts
// @direct-test-of packages/core/src/prompt/facts/resolve.ts
// @direct-test-of packages/core/src/prompt/system.ts
// @direct-test-of packages/core/src/prompt/checkout-orientation.ts
// @direct-test-of packages/core/drizzle/migrations/0931_the_run_prompts_and_the_checkout_orientation_are_taught_from_knowledge.sql
import type { TeachingEntry } from '@forge/contracts/teaching';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetTeaching, provideTeachingReader } from '../knowledge/teaching.js';
import { seededReader, seededTeaching } from '../knowledge/teaching-seed.fixture.js';

vi.mock('../db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ orgId: 'o-1', lenses: [] }] }) }),
    }),
  },
}));
vi.mock('../project-config/index.js', async (actual) => ({
  ...(await actual<object>()),
  readReleasePath: async () => ({ ok: true, path: { defaultBranch: 'dev', promotions: [] } }),
  readProjectDocument: async () => null,
}));
vi.mock('./facts/integration-facts.js', async (actual) => ({
  ...(await actual<object>()),
  loadActiveIntegrationRows: async () => [
    { provider: 'sentry', role: 'monitoring', environment: null, lastHealthStatus: null },
  ],
}));

const { registerAllIntegrations } = await import('../integration-registry.js');
const { checkoutOrientation } = await import('./checkout-orientation.js');
const { renderTestCreds } = await import('./facts/environment-keys.js');
const { renderIntegrations } = await import('./facts/integration-facts.js');
const { buildPlatformInvariantSet } = await import('./facts/invariant-set.js');
const { mandatoryPreambleBlocks } = await import('./facts/mandatory-blocks.js');
const { FORGE_FACTS } = await import('./facts/registry.js');
const { renderStageFactsText } = await import('./facts/resolve.js');
const { buildChatPreamble } = await import('./system.js');
registerAllIntegrations();

const PROJECT = 'p-1';
const MIGRATION = '0931_the_run_prompts_and_the_checkout_orientation_are_taught_from_knowledge';
const MOVED = [...seededTeaching(MIGRATION).keys()].filter((s) => s.startsWith('prompt-'));
const UNREACHED = ['prompt-retired-production-branch', 'prompt-retired-repo-path'];
const DOC = { environments: { dev: { tier: 'production', testing: 'dev' } } } as never;
const LENSES = [[], ['technical'], ['technical', 'product']] as const;

function plant(mark: (slug: string) => string, tier: 'platform' | 'project', drop?: string) {
  const seeded = new Map(seededTeaching());
  if (drop) seeded.delete(drop);
  const own = new Map<string, TeachingEntry>();
  for (const slug of MOVED.filter((s) => s !== drop)) {
    const entry = seeded.get(slug) as TeachingEntry;
    own.set(slug, { ...entry, body: `${mark(slug)} ${entry.body}`, version: 2 });
  }
  forgetTeaching();
  provideTeachingReader(async (t) => {
    if (t.orgId === null) {
      const platform = tier === 'platform' ? new Map([...seeded, ...own]) : seeded;
      return { id: 'planted', entries: platform };
    }
    return tier === 'project' && t.projectId === PROJECT ? { id: 'own', entries: own } : undefined;
  });
}

const inputs = (factsUnavailable: boolean) =>
  ({
    ladder: [],
    branches: { baseBranch: 'dev', deploysFrom: null },
    project: async () => undefined,
    projectFactKeys: [],
    orgFactKeys: [],
    alwaysInjectFacts: [],
    lessons: [],
    factsUnavailable,
    missingObligations: [],
    modules: [{ name: 'A', parentName: null }],
    contentLanguage: 'en',
  }) as never;

async function everySurface(projectId: string): Promise<string> {
  const ungranted = { provider: 'sentry', role: 'monitoring', agentGranted: false };
  const parts = [
    ...Object.values(await mandatoryPreambleBlocks('drive', projectId)),
    ...Object.values(await mandatoryPreambleBlocks('code', projectId)),
    await renderStageFactsText(inputs(true), projectId, 'drive'),
    await renderStageFactsText(inputs(false), projectId, 'release'),
    ...(await Promise.all(
      FORGE_FACTS.flatMap((f) => [
        f.render({ projectId, stage: 'drive', contentLanguage: 'vi' }),
        f.render({ projectId, stage: 'code' }),
      ]),
    )),
    (await renderTestCreds(projectId, DOC)) ?? '',
    await renderIntegrations([ungranted as never], projectId),
    ...(await Promise.all(LENSES.map((l) => buildChatPreamble(projectId, null, [...l])))),
    await checkoutOrientation(projectId, 'forge', { entries: [] }),
    await checkoutOrientation(projectId, 'forge', { unreadable: 'read' }),
  ];
  return parts.join('\n');
}

afterEach(() => {
  forgetTeaching();
  provideTeachingReader(seededReader);
});

describe('the run prompts and the checkout orientation are read from knowledge (REQ-140 BC-1)', () => {
  it('serves every moved text as the platform set holds it, with no core change', async () => {
    expect(MOVED.length).toBe(31);
    plant((slug) => `PLANTED-${slug}`, 'platform');
    const served = await everySurface(PROJECT);
    const missed = MOVED.filter((s) => !UNREACHED.includes(s) && !served.includes(`PLANTED-${s} `));
    expect(missed).toEqual([]);
  });

  it("serves a project's own text over the platform's on every surface it composes", async () => {
    plant((slug) => `OWN-${slug}`, 'project');
    const served = await everySurface(PROJECT);
    expect(MOVED.filter((s) => !UNREACHED.includes(s) && !served.includes(`OWN-${s} `))).toEqual(
      [],
    );
    expect(await everySurface('p-2')).not.toContain('OWN-');
  });

  it('fills every placeholder it names, and moves the invariant digest when the platform text moves', async () => {
    const served = await everySurface(PROJECT);
    expect(served).not.toMatch(/\{(issueDoors|affordances|rows|audience|slug|generatedLine)\}/);
    expect(served).toContain('agent access is off for this `sentry` binding');
    const before = (await buildPlatformInvariantSet()).digest;
    plant((slug) => `PLANTED-${slug}`, 'platform');
    expect((await buildPlatformInvariantSet()).digest).not.toBe(before);
  });

  it.each([
    ['prompt-drive-rules', () => mandatoryPreambleBlocks('drive', PROJECT)],
    ['prompt-pipeline-rules', () => mandatoryPreambleBlocks('code', PROJECT)],
    ['prompt-checkout-orientation', () => checkoutOrientation(PROJECT, 'forge', { entries: [] })],
    ['prompt-chat-orientation', () => buildChatPreamble(PROJECT, null, [])],
  ])('refuses by name, never an empty text, when no tier holds %s', async (slug, compose) => {
    plant(() => '', 'platform', slug);
    await expect(compose()).rejects.toThrow(new RegExp(`TEACHING_TEXT_MISSING.*\`${slug}\``));
  });
});

// @direct-test-of packages/core/src/steward/job.ts
// @direct-test-of packages/core/src/steward/prompts.ts
// @direct-test-of packages/core/src/release-batch/steward-release-facts.ts
import { beforeAll, describe, expect, it } from 'vitest';

import type { ReleaseDeclaration } from './release-batch/gate.js';
import { productionForSteward } from './release-batch/gate.js';
import { productionFact } from './release-batch/steward-release-facts.js';
import { provideStewardPorts } from './steward/index.js';
import { stewardJobBrief } from './steward/job.js';
import type { RunRow } from './steward/runs-store.js';

const path = {} as Extract<ReleaseDeclaration, { kind: 'external' }>['path'];
const production = { name: 'production' } as Extract<
  ReleaseDeclaration,
  { kind: 'external' }
>['production'];

const DECLARED: Record<string, ReleaseDeclaration> = {
  'named target': {
    kind: 'external',
    path,
    defaultBranch: 'dev',
    production,
    target: 'the Coolify app epod-prod',
  },
  'change request': {
    kind: 'promotion',
    path,
    defaultBranch: 'dev',
    production,
    promotion: { from: 'dev', to: 'release/production' },
  },
  'no production': { kind: 'no-release', defaultBranch: 'dev' },
  undeclared: {
    kind: 'undeclared-target',
    reason: 'production deploys through binding b-9, which is not an active binding',
  },
};

let declared: ReleaseDeclaration = DECLARED['no production'] as ReleaseDeclaration;

beforeAll(() => {
  provideStewardPorts({
    production: async () => productionForSteward(declared),
    judgedOn: async () => null,
    releaseFacts: async () => productionFact(declared),
  } as unknown as Parameters<typeof provideStewardPorts>[0]);
});

const run = {
  id: 'run-1',
  projectId: 'p-1',
  subjectKind: 'issue',
  subjectId: 'i-552',
  subjectKey: 'ISS-552',
  events: [{ trigger: 'release_shipped', at: '2026-12-28T00:00:00Z' }],
} as unknown as RunRow;

async function briefFor(kind: string): Promise<string> {
  declared = DECLARED[kind] as ReleaseDeclaration;
  return (await stewardJobBrief(run, ['release_followthrough'])).replace(/\s+/g, ' ');
}

// ISS-2283 c115 (FB-1674): ePOD's follow-through of ISS-552 was told in one brief that the project
// declares no production environment, so judge nothing, and that its production is deployed outside Forge.
describe('a release follow-through brief says one thing about production (ISS-2283 c115)', () => {
  it.each(['named target', 'change request'])(
    'production deployed outside Forge by a %s: judge the owed criteria on the judged build',
    async (kind) => {
      const brief = await briefFor(kind);
      expect(brief).toContain('is deployed outside Forge');
      expect(brief).not.toMatch(/declares no production environment/);
      expect(brief).not.toMatch(/Judge nothing and record no verdict/);
      expect(brief).not.toMatch(/nothing runs/i);
      expect(brief).toContain('GET /api/issues/<id>/judged-build');
      expect(brief).toContain('Judge each on the build judged-build names');
    },
  );

  it('a project that declares no production environment alone is told to judge nothing', async () => {
    const brief = await briefFor('no production');
    expect(brief).toContain('declares no production environment');
    expect(brief).toContain('Judge nothing and record no verdict');
    expect(brief).not.toContain('deployed outside Forge');
  });

  it('a release target not properly declared is said with its reason, never as no production', async () => {
    const brief = await briefFor('undeclared');
    expect(brief).not.toMatch(/declares no production environment/);
    expect(brief).not.toMatch(/Judge nothing and record no verdict/);
    expect(brief).toContain('not properly declared');
    expect(brief).toContain('which is not an active binding');
    expect(brief).toContain('GET /api/issues/<id>/judged-build');
  });
});

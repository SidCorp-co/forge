// @direct-test-of packages/core/src/project-config/acting-secrets-schema.ts
// @direct-test-of packages/core/src/project-config/rules.ts
// ISS-2095 c4: `productionRead` is retired (owner 12-17 22:58Z: a master reaches production through what
// it is granted, never a declared read path). A stored value reads without error and the reader names
// what it dropped; a write naming it is refused by name.

import { SCHEMA_BASE } from '@forge/contracts/project-config';
import { describe, expect, it } from 'vitest';
import { productionReadDropped } from './acting-secrets-schema.js';
import { checkProjectConfig } from './rules.js';
import { projectDocumentSchema } from './schema.js';

const ID = '11111111-1111-4111-8111-111111111111';
const RO = 'secret://prod/teamix-ro-dsn';

const parse = (extra: Record<string, unknown>) =>
  projectDocumentSchema.safeParse({
    $schema: `${SCHEMA_BASE}/project-v1.json`,
    version: 1,
    project: { id: ID, slug: 'demo', name: 'Demo' },
    source: {
      type: 'git',
      git: { repository: 'github.com/o/r', defaultBranch: 'main', branches: ['main'] },
    },
    workspace: { isolation: 'worktree' },
    validation: { gate: { type: 'none' } },
    environments: {
      prod: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
    },
    promotions: [],
    execution: { plugin: { source: 'o/p', ref: 'a'.repeat(40) } },
    ...extra,
  });

const ctx = { bindings: new Map(), testingProfileIds: new Set<string>() };

describe('productionRead is retired (ISS-2095 c4)', () => {
  it('reads a stored value without error, even one naming no acting secret', () => {
    const stored = parse({ productionRead: { secret: RO, role: 'teamix_ro' } });
    expect(stored.success, stored.success ? '' : stored.error.message).toBe(true);
  });

  it('names the value it dropped, and nothing where none is stored', () => {
    const stored = parse({ productionRead: { secret: RO, role: 'teamix_ro' } });
    if (!stored.success) throw new Error(stored.error.message);
    const said = productionReadDropped(stored.data) ?? '';
    expect(said).toContain(RO);
    expect(said).toContain('teamix_ro');
    expect(said).toMatch(/retired/);
    const none = parse({});
    if (!none.success) throw new Error(none.error.message);
    expect(productionReadDropped(none.data)).toBeNull();
  });

  it('refuses a write naming it by name, at its path, saying what replaced it', () => {
    const doc = parse({
      actingSecrets: [{ secret: RO, readers: ['master'] }],
      productionRead: { secret: RO, role: 'teamix_ro' },
    });
    if (!doc.success) throw new Error(doc.error.message);
    const refusals = checkProjectConfig(doc.data, ctx);
    expect(refusals).toEqual([
      expect.objectContaining({ code: 'PRODUCTION_READ_RETIRED', path: '/productionRead' }),
    ]);
    expect(refusals[0]?.detail).toContain('granted');
    expect(refusals[0]?.detail).toContain('Remove the key');
  });
});

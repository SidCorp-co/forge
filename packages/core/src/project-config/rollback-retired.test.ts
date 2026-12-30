// `rollback` is retired (ISS-1682): a release is never undone, a deploy that breaks is repaired
// forward through an urgent hotfix. A write naming it, on the project document or on a binding's
// target, is refused ROLLBACK_RETIRED saying so, never parsed and ignored, and never the bare
// UNKNOWN_KEY a typo gets.

import { SCHEMA_BASE } from '@forge/contracts/project-config';
import { describe, expect, it } from 'vitest';
import { parseVersionedDocument } from './documents.js';
import { projectDocumentSchema } from './schema.js';

const ID = '11111111-1111-4111-8111-111111111111';

const doc = (extra: Record<string, unknown>) => ({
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

describe('rollback is retired', () => {
  it('reads a document without it', () => {
    expect(projectDocumentSchema.safeParse(doc({})).success).toBe(true);
  });

  it('refuses a document naming it, by name, saying the repair goes forward', () => {
    const parsed = parseVersionedDocument(
      projectDocumentSchema,
      doc({ rollback: { strategy: 'none' } }),
      'project',
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.refusals).toHaveLength(1);
    expect(parsed.refusals[0]).toMatchObject({ code: 'ROLLBACK_RETIRED', path: '/rollback' });
    expect(parsed.refusals[0]?.detail).toContain('repaired forward');
  });

  it('still refuses a typo as an unknown key, not as the retired one', () => {
    const parsed = parseVersionedDocument(projectDocumentSchema, doc({ rollbak: {} }), 'project');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.refusals[0]?.code).toBe('UNKNOWN_KEY');
  });
});

// ISS-2276 c44, c68: the gates' raised-profile refusal and settings page still offered "a rolled-back
// release" as a cause; no rollback wording stays where a raised profile is read.
describe('no rollback wording where a raised profile is read', () => {
  it('names no rolled-back release in the gates door or its settings copy', async () => {
    const { readFileSync } = await import('node:fs');
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
    for (const text of [
      read('./gates.ts'),
      read('../../../web-v2/src/lib/i18n/copy/project-settings.json'),
    ]) {
      expect(text).not.toMatch(/rolled-back release|rolled back release/i);
    }
  });
});

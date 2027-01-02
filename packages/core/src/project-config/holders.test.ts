// A holder record carrying a password, key or token is refused: it would be served to every agent asking (ISS-2396 c8).

import { SCHEMA_BASE } from '@forge/contracts/project-config';
import { describe, expect, it } from 'vitest';
import { checkProjectConfig } from './rules.js';
import { projectDocumentSchema } from './schema.js';

const ID = '11111111-1111-4111-8111-111111111111';
const ctx = { bindings: new Map(), testingProfileIds: new Set<string>() };

function refusalsOf(holders: unknown, boxLogins?: unknown) {
  const parsed = projectDocumentSchema.safeParse({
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
    holders,
    ...(boxLogins ? { boxLogins } : {}),
  });
  if (!parsed.success) throw new Error(`the document must parse: ${parsed.error.message}`);
  return checkProjectConfig(parsed.data, ctx).filter((r) => r.code.endsWith('_CARRIES_VALUE'));
}

const STEP = {
  kind: 'step',
  who: 'Tuyen',
  what: 'ticks the Cloudflare captcha on a sign-up',
  ask: 'the EPOD-Dev room, thread sign-ups',
};

describe('a project records who holds an account or takes a human step (ISS-2396 c8)', () => {
  it('takes a holder named with what they hold or do and how to ask them', () => {
    expect(refusalsOf([STEP])).toEqual([]);
    expect(
      refusalsOf([
        {
          kind: 'account',
          who: 'the epod master',
          what: 'the EPOD admin account',
          ask: 'a handoff to epod',
        },
      ]),
    ).toEqual([]);
  });

  it('refuses by name a record that carries a password or a key, naming the field', () => {
    for (const [field, value] of [
      ['what', 'the EPOD admin account, password Tr0ub4dor&3'],
      ['ask', 'use token ghp_0123456789abcdefghijABCDEFGHIJ012345'],
    ] as const) {
      const refusals = refusalsOf([STEP, { ...STEP, [field]: value }]);
      expect(refusals, value).toHaveLength(1);
      expect(refusals[0]).toMatchObject({
        code: 'HOLDER_CARRIES_VALUE',
        path: `/holders/1/${field}`,
      });
      expect(refusals[0]?.detail).toContain('never the value');
      expect(refusals[0]?.detail).not.toContain(value);
    }
  });

  it('refuses a holder shape that is no holder, by the schema', () => {
    const parsed = projectDocumentSchema.safeParse({
      holders: [{ kind: 'step', who: 'Tuyen', password: 'x' }],
    });
    expect(parsed.success).toBe(false);
  });
});

const ON_BOX = {
  environment: 'prod',
  name: 'owner',
  role: 'org-owner',
  box: 'sid-xeon-1',
  path: '~/secrets/epod-owner.json',
};

describe('a project declares a test login kept on a runner box (ISS-2284 c94)', () => {
  it('takes where it is kept, and refuses by name a declaration carrying a value', () => {
    expect(refusalsOf([], [ON_BOX])).toEqual([]);
    for (const [field, extra] of [
      ['password', { password: 'Tr0ub4dor&3' }],
      ['path', { path: '/home/dev/ghp_0123456789abcdefghijABCDEFGHIJ012345' }],
    ] as const) {
      const refusals = refusalsOf([], [ON_BOX, { ...ON_BOX, ...extra }]);
      expect(refusals, field).toHaveLength(1);
      expect(refusals[0]).toMatchObject({
        code: 'BOX_LOGIN_CARRIES_VALUE',
        path: `/boxLogins/1/${field}`,
      });
      expect(refusals[0]?.detail).not.toContain(Object.values(extra)[0]);
    }
  });
});

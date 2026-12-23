// @direct-test-of packages/core/src/project-config/execution-schema.ts
// @direct-test-of packages/runner/crates/runner-platform/src/connector_policy.rs

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  connectorNameWarnings,
  connectorPolicySchema,
  OWNER_NAMED_CONNECTORS,
} from './connector-policy.js';

const faults = (v: unknown) => {
  const r = connectorPolicySchema.safeParse(v);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('the connector policy shape, the one runner-platform connector_policy.rs holds', () => {
  it('accepts allow, deny, both, and an empty deny that turns every connector on', () => {
    for (const ok of [
      { allow: ['claude.ai Gmail'] },
      { deny: ['claude.ai Slack', 'plugin:*:notion'] },
      { allow: ['a*'], deny: ['ab'] },
      { deny: [] },
      { allow: ['*'] },
    ]) {
      expect(faults(ok), JSON.stringify(ok)).toEqual([]);
    }
  });

  it.each([
    [{}, 'neither'],
    [{ allow: 'x' }, 'allow'],
    [{ deny: [1] }, 'deny.0'],
    [{ deny: ['a'], extra: 1 }, 'extra'],
    [{ deny: [''] }, 'not empty'],
    [{ deny: [' a'] }, 'leading or trailing'],
    [{ deny: ['a\u0007'] }, 'control'],
    [{ deny: ['a', 'a'] }, 'twice'],
    [{ allow: ['a'], deny: ['a'] }, 'both'],
    [{ deny: ['forge'] }, 'forge'],
    [{ deny: ['for*'] }, 'forge'],
    [{ deny: ['x'.repeat(201)] }, 'at most 200'],
  ])('refuses %j naming what is wrong', (policy, says) => {
    expect(faults(policy).join('\n')).toContain(says);
  });
});

describe('a connector name no one knows is named at the write, not refused', () => {
  const says = (p: { allow?: string[]; deny?: string[] }) =>
    connectorNameWarnings(p).map((w) => `${w.path}: ${w.detail}`);

  it('names a misspelt connector with the nearest known one', () => {
    const w = says({ deny: ['claude.ai Asanna', 'claude.ai Notion'] });
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('/execution/connectors/deny/0');
    expect(w[0]).toContain('Did you mean `claude.ai Asana`?');
  });

  it('names a name differing only by case, since names match exactly', () => {
    expect(says({ allow: ['claude.ai gmail'] })[0]).toContain('only by case');
  });

  it('names a name of no known shape, with no suggestion', () => {
    const w = says({ deny: ['Nonesuch'] });
    expect(w).toHaveLength(1);
    expect(w[0]).not.toContain('Did you mean');
  });

  it('stays quiet for correct names, patterns, plugin names, and an empty or absent list', () => {
    expect(
      says({ deny: ['claude.ai Slack', 'claude.ai Keyword*', 'plugin:x:y', 'claude.ai *'] }),
    ).toEqual([]);
    expect(says({ deny: [] })).toEqual([]);
    expect(connectorNameWarnings(undefined)).toEqual([]);
  });

  it('holds the owner-named list the runner holds', () => {
    const rs = readFileSync(
      new URL('../../../runner/crates/runner-platform/src/connector_policy.rs', import.meta.url),
      'utf8',
    );
    const exact = [...rs.matchAll(/^\s*"(claude\.ai [^"*]+)",$/gm)].map((m) => m[1]);
    expect([...OWNER_NAMED_CONNECTORS].sort()).toEqual([...new Set(exact)].sort());
  });
});

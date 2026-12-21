// @direct-test-of packages/core/src/project-config/execution-schema.ts
import { describe, expect, it } from 'vitest';
import { connectorPolicySchema } from './connector-policy.js';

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

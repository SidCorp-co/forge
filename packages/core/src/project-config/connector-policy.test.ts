// @direct-test-of packages/core/src/project-config/execution-schema.ts
// @direct-test-of packages/runner/crates/runner-platform/src/connector_policy.rs

import { describe, expect, it } from 'vitest';
import { connectorNameCheck, connectorPolicySchema } from './connector-policy.js';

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

describe('a connector name is judged against what the bound boxes reported (ISS-2114)', () => {
  const a = {
    box: 'sid-xeon-1',
    names: ['claude.ai Asana', 'claude.ai Notion', 'plugin:x:notion'],
  };
  const b = { box: 'mac-mini', names: ['claude.ai Gmail'] };
  const silent = { box: 'old-box', names: null };
  const check = (p: { allow?: string[]; deny?: string[] }, boxes: (typeof a | typeof silent)[]) => {
    const r = connectorNameCheck(p, boxes);
    return {
      refused: r.refusals.map((w) => `${w.code} ${w.path}: ${w.detail}`),
      warned: r.warnings.map((w) => `${w.code} ${w.path}: ${w.detail}`),
    };
  };

  it('accepts a name or pattern any one bound box reported, with nothing said', () => {
    expect(
      check({ deny: ['claude.ai Gmail', 'claude.ai Asana', 'plugin:*:notion', 'claude.ai *'] }, [
        a,
        b,
      ]),
    ).toEqual({ refused: [], warned: [] });
  });

  it('refuses a name no box knows once all have reported, naming it, its place and the known names', () => {
    const r = check({ deny: ['claude.ai Notion', 'claude.ai Asanna'] }, [a, b]);
    expect(r.warned).toEqual([]);
    expect(r.refused).toHaveLength(1);
    expect(r.refused[0]).toContain('CONNECTOR_NAME_UNKNOWN /execution/connectors/deny/1');
    expect(r.refused[0]).toContain('"claude.ai Asanna"');
    expect(r.refused[0]).toContain('Did you mean `claude.ai Asana`?');
    expect(r.refused[0]).toContain('`claude.ai Gmail`');
    expect(r.refused[0]).toContain('Nothing was saved');
    expect(check({ allow: ['claude.ai gmail'] }, [a, b]).refused[0]).toContain('only by case');
  });

  it('warns, naming the missing report, where a box that has not reported could know the name', () => {
    const r = check({ deny: ['claude.ai Asanna'] }, [a, silent]);
    expect(r.refused).toEqual([]);
    expect(r.warned).toHaveLength(1);
    expect(r.warned[0]).toContain('CONNECTOR_REPORT_MISSING /execution/connectors/deny/0');
    expect(r.warned[0]).toContain('`old-box` has not reported');
    expect(r.warned[0]).not.toContain('matches no connector');
    expect(check({ deny: ['claude.ai Asana'] }, [a, silent])).toEqual({ refused: [], warned: [] });
  });

  it('warns that no box is bound where none is, and says nothing for an absent or empty policy', () => {
    expect(check({ deny: ['claude.ai X'] }, []).warned[0]).toContain('no box is bound');
    expect(check({ deny: [] }, [a])).toEqual({ refused: [], warned: [] });
    expect(connectorNameCheck(undefined, [a])).toEqual({ refusals: [], warnings: [] });
  });
});

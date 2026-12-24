import { securityConfigSchema, securityRefusalCode } from '@forge/contracts/security';
import { describe, expect, it } from 'vitest';
import { diffFindings, enablementRefusal } from './rules.js';

const f = (fingerprint: string) => ({ fingerprint, summary: `finding ${fingerprint}` });

describe('diffFindings: only a fingerprint not on the record wakes', () => {
  it('a new fingerprint is fresh', () => {
    expect(diffFindings([f('a')], []).fresh).toEqual([f('a')]);
  });

  it('the same finding twice wakes once: the second report finds it on the record', () => {
    const first = diffFindings([f('a')], []);
    expect(first.fresh).toHaveLength(1);
    const second = diffFindings([f('a')], [{ fingerprint: 'a', state: 'new' }]);
    expect(second.fresh).toHaveLength(0);
    expect(second.seen).toEqual(['a']);
  });

  it('an acknowledged finding does not wake again', () => {
    const d = diffFindings([f('a')], [{ fingerprint: 'a', state: 'acknowledged' }]);
    expect(d.fresh).toHaveLength(0);
    expect(d.acknowledged).toEqual(['a']);
  });

  it('a new one beside a held one wakes for the new one alone', () => {
    const d = diffFindings([f('a'), f('b')], [{ fingerprint: 'a', state: 'acknowledged' }]);
    expect(d.fresh.map((x) => x.fingerprint)).toEqual(['b']);
  });
});

describe('the security block', () => {
  it('a project without the block runs nothing: the check is refused SECURITY_NOT_ENABLED', () => {
    expect(enablementRefusal(undefined, 'edge-log')?.code).toBe('SECURITY_NOT_ENABLED');
  });

  it('a check the block does not name is refused by name', () => {
    const block = securityConfigSchema.parse({
      checks: [{ check: 'edge-log', targets: ['webauto-prod'] }],
    });
    expect(enablementRefusal(block, 'host-diff')).toMatchObject({
      code: 'SECURITY_CHECK_NOT_ENABLED',
    });
    expect(enablementRefusal(block, 'edge-log')).toBeNull();
  });

  it('an unknown check in the block is refused, naming it', () => {
    const r = securityConfigSchema.safeParse({
      checks: [{ check: 'port-scan', targets: ['x1'] }],
    });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0]?.message).toContain('"port-scan" is no security check');
      expect(r.error.issues[0]?.path).toEqual(['checks', 0, 'check']);
    }
  });

  it('a secret value inlined where a reference belongs is refused', () => {
    const r = securityConfigSchema.safeParse({
      checks: [
        {
          check: 'edge-log',
          targets: ['webauto-prod'],
          secrets: [{ env: 'OPS_KEY', secret: 'hunter2-plain-value' }],
        },
      ],
    });
    expect(r.success).toBe(false);
  });

  it('a key the block does not define (a password) is refused, not dropped', () => {
    const r = securityConfigSchema.safeParse({
      checks: [{ check: 'edge-log', targets: ['h1'], password: 'x' }],
    });
    expect(r.success).toBe(false);
  });

  it('the document write names an unknown check SECURITY_CHECK_UNKNOWN, any other fault stays a schema fault', () => {
    const unknown = securityConfigSchema.safeParse({
      checks: [{ check: 'port-scan', targets: ['x1'] }],
    });
    const asDocument = (issue: { code: string; path: PropertyKey[] }) => ({
      ...issue,
      path: ['security', ...issue.path],
    });
    if (unknown.success) throw new Error('an unknown check must not parse');
    const issue = unknown.error.issues[0];
    if (!issue) throw new Error('no issue');
    expect(securityRefusalCode(asDocument(issue))).toBe('SECURITY_CHECK_UNKNOWN');
    expect(
      securityRefusalCode({
        code: 'invalid_format',
        path: ['security', 'checks', 0, 'targets', 0],
      }),
    ).toBeNull();
  });
});

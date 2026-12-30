import {
  type CriterionProbe,
  criterionProbeSchema,
  type OpsReading,
  verdictProbeSchema,
} from '@forge/contracts/criterion-probes';
import { describe, expect, it } from 'vitest';
import {
  opsReadingFault,
  probeNote,
  probeRuleFault,
  probeSecretRefusals,
  restsOnKept,
} from './probe-rules.js';

const request = (over: Partial<Extract<CriterionProbe, { kind: 'request' }>['request']> = {}) =>
  criterionProbeSchema.parse({
    kind: 'request',
    request: { method: 'GET', path: '/api/health', as: 'replayer', ...over },
    expect: { status: 200 },
  });

const command = (argv: string[]) =>
  criterionProbeSchema.parse({ kind: 'command', command: { argv }, expect: { exitCode: 0 } });

const codes = (probe: CriterionProbe) => probeSecretRefusals(probe).map((r) => [r.code, r.path]);

describe('probeSecretRefusals', () => {
  it('takes a probe with no credential in it', () => {
    expect(codes(request({ headers: { Accept: 'application/json' }, body: '{"n":1}' }))).toEqual(
      [],
    );
    expect(codes(command(['node', 'scripts/probe.mjs', '--json']))).toEqual([]);
  });

  it('refuses a header that carries a credential whatever it holds, at the header', () => {
    for (const name of ['Authorization', 'cookie', 'X-Api-Key', 'Proxy-Authorization']) {
      expect(codes(request({ headers: { [name]: 'x' } }))).toEqual([
        ['VERDICT_PROBE_SECRET', `/probe/request/headers/${name}`],
      ]);
    }
  });

  it('refuses a credential-shaped value wherever it is, without echoing it', () => {
    const token = `ghp_${'Z9y8X7w6'.repeat(4)}`;
    const found = probeSecretRefusals(command(['gh', 'api', token]));
    expect(found.map((r) => r.path)).toEqual(['/probe/command/argv/2']);
    expect(JSON.stringify(found)).not.toContain(token);
    expect(codes(request({ path: '/x?access_token=abcdef123' }))).toEqual([
      ['VERDICT_PROBE_SECRET', '/probe/request/path'],
    ]);
    expect(codes(request({ body: '{"password":"hunter22"}' }))).toEqual([
      ['VERDICT_PROBE_SECRET', '/probe/request/body'],
    ]);
  });
});

describe('probeRuleFault', () => {
  const facts = { criterion: 4, verdict: 'pass', sent: false, kept: false } as const;

  it('refuses a pass or short on an observable criterion with no probe sent or kept', () => {
    for (const verdict of ['pass', 'short']) {
      expect(probeRuleFault({ ...facts, verdict, criterionClass: 'observable' })?.code).toBe(
        'VERDICT_PROBE_REQUIRED',
      );
    }
  });

  it('takes one that sends a probe or finds one kept, and a fail or skip that has neither', () => {
    const observable = { ...facts, criterionClass: 'observable' } as const;
    expect(probeRuleFault({ ...observable, sent: true })).toBeNull();
    expect(probeRuleFault({ ...observable, kept: true })).toBeNull();
    expect(probeRuleFault({ ...observable, verdict: 'fail' })).toBeNull();
    expect(probeRuleFault({ ...observable, verdict: 'skipped' })).toBeNull();
  });

  it('refuses a probe on a code property and owes none on it or on an unclassed criterion', () => {
    expect(probeRuleFault({ ...facts, criterionClass: 'code_property', sent: true })?.code).toBe(
      'VERDICT_PROBE_CODE_PROPERTY',
    );
    expect(probeRuleFault({ ...facts, criterionClass: 'code_property' })).toBeNull();
    expect(probeRuleFault({ ...facts, criterionClass: null })).toBeNull();
  });

  it('names the ops reading to declare when it refuses a pass with no probe (ISS-2093 c12)', () => {
    const fault = probeRuleFault({ ...facts, criterionClass: 'observable' });
    expect(fault?.detail).toContain('kind: "ops"');
    expect(fault?.detail).toMatch(/reader.*readAt.*read: "pod" \| "log".*target.*answer.*build/u);
  });

  it('takes an ops reading where a probe is owed, and refuses one on a code property', () => {
    const ops = { ...facts, sent: true, ops: true } as const;
    expect(probeRuleFault({ ...ops, criterionClass: 'observable' })).toBeNull();
    expect(probeRuleFault({ ...ops, criterionClass: 'server_side' })).toBeNull();
    expect(probeRuleFault({ ...ops, criterionClass: 'code_property' })?.code).toBe(
      'VERDICT_PROBE_CODE_PROPERTY',
    );
  });

  it('refuses a probe on a server-side check and owes none on it (REQ-36 BC-21)', () => {
    const server = { ...facts, criterionClass: 'server_side' } as const;
    expect(probeRuleFault({ ...server, sent: true })?.code).toBe('VERDICT_PROBE_SERVER_SIDE');
    for (const verdict of ['pass', 'short', 'fail', 'skipped']) {
      expect(probeRuleFault({ ...server, verdict })).toBeNull();
    }
  });
});

describe('what a verdict rests on and records', () => {
  it('rests on the kept probe only for a verdict that ran something', () => {
    expect(['pass', 'short', 'fail', 'skipped'].map(restsOnKept)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it('names the probe, or the rule that exempts an earned verdict from one', () => {
    expect(probeNote('pass', 'observable', 'p-1')).toBe('p-1');
    expect(probeNote('pass', null, null)).toBe('not owed: no design classes this criterion');
    expect(probeNote('short', 'code_property', null)).toBe(
      'not owed: a code property is judged against the diff',
    );
    expect(probeNote('pass', 'server_side', null)).toBe(
      'not owed: a server-side check is judged from its capture',
    );
    expect(probeNote('fail', null, null)).toBeNull();
  });
});

describe('an ops reading (ISS-2093 c12)', () => {
  const sha = '056e23fd3c4b2a1f0e9d8c7b6a5f4e3d2c1b0a99';
  const now = new Date('2026-12-31T09:00:00Z');
  const reading = (over: Partial<OpsReading['ops']> = {}): OpsReading =>
    verdictProbeSchema.parse({
      kind: 'ops',
      ops: {
        reader: 'forge-ops, qa run 7f3a',
        readAt: '2026-12-31T08:55:00Z',
        read: 'pod',
        target: 'kubectl get pod -l app=forge-core',
        answer: 'forge-core-7d9 Running, restarts 0',
        build: sha,
        ...over,
      },
    }) as OpsReading;

  it('is a probe kind the verdict door takes, and never a kept one', () => {
    expect(reading().kind).toBe('ops');
    expect(criterionProbeSchema.safeParse(reading()).success).toBe(false);
  });

  it('refuses a reading that names no who, when, what or answer, at its path', () => {
    const { ops } = reading();
    for (const field of ['reader', 'readAt', 'read', 'target', 'answer', 'build']) {
      const parsed = verdictProbeSchema.safeParse({
        kind: 'ops',
        ops: Object.fromEntries(Object.entries(ops).filter(([k]) => k !== field)),
      });
      expect(parsed.success, field).toBe(false);
      expect(parsed.error?.issues[0]?.path).toEqual(['ops', field]);
    }
    expect(
      verdictProbeSchema.safeParse({ kind: 'ops', ops: { ...ops, readAt: 'yesterday' } }).success,
    ).toBe(false);
  });

  it('passes where it observed the build the verdict names', () => {
    expect(opsReadingFault(3, reading(), { kind: 'commit', value: sha }, now)).toBeNull();
    expect(
      opsReadingFault(
        3,
        reading({ build: sha.toUpperCase() }),
        { kind: 'commit', value: sha },
        now,
      ),
    ).toBeNull();
    expect(
      opsReadingFault(
        3,
        reading({ build: '0.4.0-dev.1192' }),
        { kind: 'release', value: '0.4.0-dev.1192' },
        now,
      ),
    ).toBeNull();
  });

  it('refuses a reading of another build, or of no named build, by name', () => {
    const other = opsReadingFault(3, reading(), { kind: 'commit', value: 'a'.repeat(40) }, now);
    expect([other?.code, other?.path]).toEqual(['VERDICT_PROBE_OPS_BUILD', '/probe/ops/build']);
    expect(other?.detail).toContain(sha);
    const unnamed = opsReadingFault(3, reading(), null, now);
    expect([unnamed?.code, unnamed?.path]).toEqual(['VERDICT_PROBE_OPS_BUILD', '/identity']);
  });

  it('refuses a reading dated after now, past a few minutes of skew', () => {
    const later = opsReadingFault(
      3,
      reading({ readAt: '2026-12-31T09:30:00Z' }),
      { kind: 'commit', value: sha },
      now,
    );
    expect([later?.code, later?.path]).toEqual(['VERDICT_PROBE_OPS_BUILD', '/probe/ops/readAt']);
    expect(
      opsReadingFault(
        3,
        reading({ readAt: '2026-12-31T09:02:00Z' }),
        { kind: 'commit', value: sha },
        now,
      ),
    ).toBeNull();
  });

  it('is named on the verdict record, and a credential in it is refused unechoed', () => {
    expect(probeNote('pass', 'observable', null, reading())).toBe(
      'ops reading of pod by forge-ops, qa run 7f3a at 2026-12-31T08:55:00Z',
    );
    const leaked = probeSecretRefusals(
      reading({ answer: 'token=ghp_0123456789abcdefghijABCDEFGHIJ0123456789' }),
    );
    expect(leaked.map((r) => [r.code, r.path])).toEqual([
      ['VERDICT_PROBE_SECRET', '/probe/ops/answer'],
    ]);
  });
});

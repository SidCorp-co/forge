/**
 * A red integration test the merge check reran (ISS-1120): red at the merge base too is `base-red`,
 * green on a rerun at the head is `flaky`, and neither is the change's, so a report whose only reds
 * are those is recorded as passing, naming them apart, as the close reads it (ISS-2371).
 *
 * @direct-test-of packages/core/src/issues/own-test-red.ts
 */
import { randomUUID } from 'node:crypto';
import {
  MERGE_CHECK_KINDS,
  type MergeCheckReport,
  mergeCheckReportSchema,
  REQUIRED_MERGE_CHECKS,
  type RequiredMergeCheck,
} from '@forge/contracts/merge-check';
import { describe, expect, it } from 'vitest';
import { checkRefusal, recordFields } from './merge-check-rules.js';
import { ownReds } from './own-test-red.js';

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const FULL = { fastDelivery: false, debtIds: [] } as const;
const RED = 'packages/core/tests/integration/slow-reads-at-scale.test.ts';
const GREEN = 'packages/core/tests/integration/other-e2e.test.ts';

const run = (name: RequiredMergeCheck, over: Partial<MergeCheckReport['checks'][number]> = {}) => ({
  id: randomUUID(),
  kind: MERGE_CHECK_KINDS[name],
  name,
  startedAt: '2026-11-07T06:00:00.000Z',
  scope: name === 'integration-tests' ? '@forge/core integration' : 'workspace',
  command: `run ${name}`,
  files: [],
  result: 'pass' as const,
  durationMs: 1500,
  ...over,
});

/** A full report whose integration run went red over RED (and held GREEN). */
function redOver() {
  const checks = REQUIRED_MERGE_CHECKS.map((n) =>
    run(n, n === 'integration-tests' ? { result: 'fail', files: [RED, GREEN] } : {}),
  );
  const integration = checks.find((c) => c.name === 'integration-tests');
  if (!integration) throw new Error('no integration check');
  return { checks, integration };
}

const at = (
  where: 'head' | 'base',
  result: 'pass' | 'fail' | 'absent' | 'error',
  failed: string[] = ['slow reads > reads one page'],
) => ({
  at: where,
  sha: where === 'head' ? HEAD : BASE,
  result,
  command: `(cd packages/core && pnpm exec vitest run --config vitest.integration.config.ts ${RED})`,
  startedAt: '2026-11-07T06:05:00.000Z',
  durationMs: 9000,
  ...(result === 'fail' ? { failed } : {}),
});

const withReruns = (checks: MergeCheckReport['checks'], reruns: unknown[]) =>
  mergeCheckReportSchema.parse({
    base: { branch: 'dev', sha: BASE },
    head: HEAD,
    mode: 'pre-merge',
    touched: [{ path: 'README.md', change: 'changed' }],
    checks,
    reruns,
    patchId: '7'.repeat(40),
  });

describe('an integration red the base holds too, or one that flips (ISS-1120)', () => {
  it('takes a report whose only red is base-red, and records it as passing, naming it apart', () => {
    const { checks, integration } = redOver();
    const report = withReruns(checks, [
      {
        check: integration.id,
        file: RED,
        verdict: 'base-red',
        runs: [at('head', 'fail'), at('base', 'fail')],
      },
    ]);
    expect(checkRefusal(report)).toBeNull();
    const fields = recordFields(report, [], FULL);
    const field = (key: string) => fields.find((f) => f.key === key)?.value ?? '';
    expect(field('result')).toBe('pass');
    expect(field('lead')).toContain('1 base-red');
    expect(field('base-red')).toContain(RED);
    expect(field('base-red')).toContain(`fail at ${BASE.slice(0, 12)}`);
    expect(field('flaky')).toBe('');
  });

  it('takes a report whose only red flipped green on its rerun at the head, naming it flaky', () => {
    const { checks, integration } = redOver();
    const report = withReruns(checks, [
      { check: integration.id, file: RED, verdict: 'flaky', runs: [at('head', 'pass')] },
    ]);
    expect(checkRefusal(report)).toBeNull();
    const fields = recordFields(report, [], FULL);
    expect(fields.find((f) => f.key === 'flaky')?.value).toContain(RED);
  });

  it('refuses a red the base does not share as the change’s own, naming the file', () => {
    const { checks, integration } = redOver();
    const report = withReruns(checks, [
      {
        check: integration.id,
        file: RED,
        verdict: 'branch-red',
        runs: [at('head', 'fail'), at('base', 'pass')],
      },
    ]);
    const out = checkRefusal(report);
    expect(out?.code).toBe('MERGE_CHECK_RED');
    expect(out?.detail).toContain(RED);
    expect(out?.detail).toContain('green at the merge base');
  });

  it('refuses a red integration run no rerun classed, as before', () => {
    const { checks } = redOver();
    expect(checkRefusal(withReruns(checks, []))?.code).toBe('MERGE_CHECK_RED');
  });

  it('never lets a rerun excuse any other check', () => {
    const { checks, integration } = redOver();
    const typecheck = checks.find((c) => c.name === 'typecheck');
    if (!typecheck) throw new Error('no typecheck');
    typecheck.result = 'fail';
    const report = withReruns(checks, [
      {
        check: integration.id,
        file: RED,
        verdict: 'base-red',
        runs: [at('head', 'fail'), at('base', 'fail')],
      },
    ]);
    expect(checkRefusal(report)?.detail).toContain('`typecheck`');
  });
});

describe('the reruns a report may name', () => {
  const parse = (reruns: unknown[]) => {
    const { checks, integration } = redOver();
    return {
      integration,
      result: (rs: (id: string) => unknown[]) =>
        mergeCheckReportSchema.safeParse({
          base: { branch: 'dev', sha: BASE },
          head: HEAD,
          mode: 'pre-merge',
          touched: [{ path: 'README.md', change: 'changed' }],
          checks,
          reruns: rs(integration.id),
          patchId: '7'.repeat(40),
        }),
      reruns,
    };
  };

  it('refuses a verdict its runs do not bear out, by name', () => {
    const { result } = parse([]);
    const out = result((id) => [
      { check: id, file: RED, verdict: 'base-red', runs: [at('head', 'fail'), at('base', 'pass')] },
    ]);
    expect(out.success).toBe(false);
    expect(JSON.stringify(out.error?.issues)).toContain('branch-red');
    const other = result((id) => [
      {
        check: id,
        file: RED,
        verdict: 'base-red',
        runs: [at('head', 'fail', ['slow reads > reads two pages']), at('base', 'fail')],
      },
    ]);
    expect(other.success).toBe(false);
    expect(JSON.stringify(other.error?.issues)).toContain('branch-red');
  });

  it('refuses a rerun of a file its check did not run, or of a check that did not go red', () => {
    const { result } = parse([]);
    const out = result((id) => [
      {
        check: id,
        file: 'packages/core/tests/integration/never.test.ts',
        verdict: 'flaky',
        runs: [at('head', 'pass')],
      },
    ]);
    expect(out.success).toBe(false);
    expect(JSON.stringify(out.error?.issues)).toContain('did not run');
  });

  it('refuses a rerun with no run at the head checked', () => {
    const { result } = parse([]);
    const out = result((id) => [
      { check: id, file: RED, verdict: 'base-red', runs: [at('base', 'fail')] },
    ]);
    expect(out.success).toBe(false);
    expect(JSON.stringify(out.error?.issues)).toContain('once at the head');
  });
});

describe('the tests a run did not run itself (REQ-140 BC-7)', () => {
  it('records an inherited pass and a file no run reached apart from base-red and flaky', () => {
    const checks = REQUIRED_MERGE_CHECKS.map((n) => run(n));
    const report = mergeCheckReportSchema.parse({
      base: { branch: 'dev', sha: BASE },
      head: HEAD,
      mode: 'pre-merge',
      touched: [{ path: 'README.md', change: 'changed' }],
      checks,
      testResults: {
        freshPass: 3,
        inheritedPass: [
          {
            scope: '@forge/core',
            file: 'packages/core/src/a.test.ts',
            key: 'c'.repeat(64),
            from: BASE,
          },
        ],
        baseRed: [],
        flaky: [],
        notRun: [{ scope: 'scripts', file: 'scripts/b.test.mjs', why: 'no run reached it' }],
      },
      patchId: '7'.repeat(40),
    });
    const keys = recordFields(report, [], FULL).map((f) => f.key);
    expect(keys).toContain('inherited-pass');
    expect(keys).toContain('not-run');
    expect(keys).not.toContain('base-red');
  });

  it('refuses a key that is not a digest, so a pass cannot name an input it never keyed', () => {
    const checks = REQUIRED_MERGE_CHECKS.map((n) => run(n));
    const parse = () =>
      mergeCheckReportSchema.parse({
        base: { branch: 'dev', sha: BASE },
        head: HEAD,
        mode: 'pre-merge',
        touched: [{ path: 'README.md', change: 'changed' }],
        checks,
        testResults: {
          freshPass: 0,
          inheritedPass: [{ scope: 's', file: 'f.test.ts', key: 'not-a-digest', from: BASE }],
          baseRed: [],
          flaky: [],
          notRun: [],
        },
        patchId: '7'.repeat(40),
      });
    expect(parse).toThrow(/sha-256/);
  });
});

describe("the close reads the issue's own test net of what its merge check classified (ISS-2371)", () => {
  const own = (report: MergeCheckReport, applied: Parameters<typeof recordFields>[2]) =>
    ownReds(
      report.checks.map((c) => ({ ...c, headSha: HEAD, via: 'merge-check' })),
      recordFields(report, [], applied),
    );

  it('reads a red every file of which the record names base-red or flaky as no red of the issue', () => {
    const { checks, integration } = redOver();
    const report = withReruns(checks, [
      {
        check: integration.id,
        file: RED,
        verdict: 'base-red',
        runs: [at('head', 'fail'), at('base', 'fail')],
      },
      { check: integration.id, file: GREEN, verdict: 'flaky', runs: [at('head', 'pass')] },
    ]);
    expect(own(report, FULL)).toEqual([]);
  });

  it('holds on a branch-red file passed as cleanup debt, naming the file', () => {
    const { checks, integration } = redOver();
    const report = mergeCheckReportSchema.parse({
      ...withReruns(checks, [
        {
          check: integration.id,
          file: RED,
          verdict: 'branch-red',
          runs: [at('head', 'fail'), at('base', 'pass')],
        },
      ]),
      debts: [
        {
          kind: 'red',
          check: 'integration-tests',
          where: RED,
          detail: 'red at the head, green at the base',
          impact: { type: 'api', rating: 'low', reason: 'a read nobody calls yet' },
        },
      ],
    });
    expect(checkRefusal(report, true)).toBeNull();
    const held = own(report, { fastDelivery: true, debtIds: [randomUUID()] });
    expect(held).toHaveLength(1);
    expect(held[0]).toContain(RED);
    expect(held[0]).toContain('integration-tests');
  });

  it('holds on a red no passing record classified, and on any red a record does not excuse', () => {
    const { checks } = redOver();
    const red = checks.map((c) => ({ ...c, headSha: HEAD, via: 'merge-check' }));
    expect(ownReds(red, null)).toEqual([expect.stringContaining(RED)]);
    const byHand = red.map((c) => ({ ...c, via: 'report' }));
    const classed = [{ key: 'base-red', value: `1 red at the merge base too: ${RED}` }];
    expect(ownReds(byHand, classed)).toHaveLength(1);
    const direct = red.map((c) => (c.name === 'direct-tests' ? { ...c, result: 'fail' } : c));
    expect(ownReds(direct, classed)).toEqual([expect.stringContaining('direct-tests')]);
  });
});

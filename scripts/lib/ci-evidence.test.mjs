// @direct-test-of scripts/merge-check.mjs

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { readCiEvidence, takeFromCi, testsFrom } from './ci-evidence.mjs';
import { runDirectTests } from './direct-test-run.mjs';
import { CannotRead } from './github-reads.mjs';
import { testResultsOf } from './test-cache.mjs';

const HEAD = 'a'.repeat(40);
const RUN = 'https://github.com/o/r/actions/runs/77';
const gate = (id, conclusion, status = 'completed') => ({
  id,
  name: 'ci-passed',
  status,
  conclusion,
  html_url: `${RUN}/job/${id}`,
  app: { slug: 'github-actions' },
});
const readerOf = (gates, jobs = []) => ({
  checkRunsNamed: () => gates,
  jobs: (id) => (id === 77 ? jobs : []),
});
const read = (gates, jobs) =>
  readCiEvidence(() => readerOf(gates, jobs), { head: HEAD, branch: 'dev' });
const greenRun = (jobs) => read([gate(1, 'success')], jobs);
const job = (name, conclusion) => ({ name, conclusion });

describe('the evidence is ci-passed on the exact commit, refused by name without it (ISS-2093)', () => {
  it('refuses CI_EVIDENCE_ABSENT where none ran, one still runs, or GitHub has no such commit', () => {
    const unpushed = readCiEvidence(
      () => {
        throw new CannotRead('gh api x: No commit found for SHA: a (HTTP 422)');
      },
      { head: HEAD, branch: 'dev' },
    );
    for (const r of [read([]), read([gate(1, null, 'in_progress')]), unpushed]) {
      expect(r.refusal).toMatch(/^CI_EVIDENCE_ABSENT: /);
      expect(r.refusal).toContain('gh workflow run CI --ref <branch> -f base=dev');
      expect(r.exit).toBe(2);
    }
  });

  it('reads the latest decided run: red after green is CI_EVIDENCE_RED, a cancelled one says nothing', () => {
    const red = read([gate(1, 'success'), gate(2, 'failure')]);
    expect([red.refusal.split(':')[0], red.exit]).toEqual(['CI_EVIDENCE_RED', 1]);
    const green = read([gate(1, 'success'), gate(2, 'cancelled')], [job('core', 'success')]);
    expect([green.refusal, green.url, green.jobs.get('core')]).toEqual([undefined, RUN, 'success']);
  });

  it('a check another app left, and a read that failed, are never green', () => {
    expect(read([{ ...gate(1, 'success'), app: { slug: 'x' } }]).refusal).toMatch(/ABSENT/);
    const failed = readCiEvidence(
      () => {
        throw new CannotRead('gh api x: HTTP 401');
      },
      { head: HEAD, branch: 'dev' },
    );
    expect([failed.refusal.split(':')[0], failed.exit]).toEqual(['CI_EVIDENCE_UNREADABLE', 2]);
  });

  it('CI runs the tests, the fast lane runs its own, and a full-lane landing takes them', () => {
    expect(testsFrom({ lane: 'full', env: { GITHUB_ACTIONS: 'true' } })).toBe('here');
    expect(testsFrom({ lane: 'fast', env: {} })).toBe('here');
    expect(testsFrom({ lane: 'full', env: {} })).toBe('ci');
  });
});

describe('what CI ran on the commit is not run again on it', () => {
  const selection = {
    unit: [
      { collection: { name: '@forge/core', ciJob: 'core' }, files: [{ test: 'a.test.ts' }] },
      { collection: { name: 'web-v2', ciJob: 'web' }, files: [{ test: 'w.test.tsx' }] },
    ],
    integ: [
      {
        collection: { name: '@forge/core integration', ciJob: 'core-integration' },
        files: [{ test: 'i.test.ts' }],
      },
    ],
    crates: [{ crate: 'runner-core', modules: [{ path: 'r.rs' }], testTargets: [], untested: [] }],
  };
  const taken = (jobs) => takeFromCi(greenRun(jobs), selection);
  const said = ({ checks }) => checks.map((c) => `${c.scope} ${c.result}`);
  const left = ({ rest }) => [rest.unit.length, rest.integ.length, rest.crates.length];

  it("dev's merge-check job covers every package's selection", () => {
    const t = taken([job('merge-check', 'success')]);
    expect(left(t)).toEqual([0, 0, 0]);
    expect(said(t)).toEqual([
      '@forge/core pass',
      'web-v2 pass',
      '@forge/core integration pass',
      'runner/runner-core pass',
    ]);
    expect(testResultsOf({ checks: t.checks, inherited: [{}] }).freshPass).toBe(0);
  });

  it('a job that was skipped or is not in the run covers nothing: its selection is still owed here', () => {
    const t = taken([job('core', 'success'), job('web', 'skipped')]);
    expect(said(t)).toEqual(['@forge/core pass']);
    expect(t.rest.unit.map((c) => c.collection.name)).toEqual(['web-v2']);
    expect(left(t)).toEqual([1, 1, 1]);
  });

  it('post-merge core-integration not green is recorded none, never a pass and never run again', () => {
    for (const conclusion of ['failure', 'cancelled', null]) {
      const t = taken([job('core', 'success'), job('core-integration', conclusion)]);
      const c = t.checks.find((x) => x.name === 'integration-tests');
      expect([conclusion, c.result, t.rest.integ]).toEqual([conclusion, 'none', []]);
      expect(c.note).toContain(conclusion ?? 'running');
    }
  });

  const root = mkdtempSync(join(tmpdir(), 'ci-evidence-'));
  for (const [path, text] of [
    ['packages/web-v2/src/a.ts', 'export const a = 1;\n'],
    ['packages/web-v2/src/a.test.ts', "import { a } from './a';\n"],
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  for (const args of [
    ['init', '-q'],
    ['add', '.'],
  ])
    spawnSync('git', args, { cwd: root });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  afterEach(() => vi.restoreAllMocks());
  it('through the run layer: no vitest starts for a covered selection, and one does without CI', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const commands = (ci) => {
      const calls = [];
      const { checks } = runDirectTests(root, {
        touched: [{ path: 'packages/web-v2/src/a.ts', change: 'changed' }],
        integration: true,
        exec: (argv) => {
          calls.push(argv.join(' '));
          return { ok: true, status: 0, stdout: '', stderr: '', startedAt: 0, durationMs: 1 };
        },
        ci,
      });
      expect(checks.filter((c) => c.result === 'fail')).toEqual([]);
      expect(checks.some((c) => c.name === 'direct-tests' && c.files.length > 0)).toBe(true);
      return calls.filter((c) => c.includes('vitest')).length;
    };
    const evidence = greenRun([job('merge-check', 'success')]);
    expect(commands((selected) => takeFromCi(evidence, selected))).toBe(0);
    expect(commands(null)).toBeGreaterThan(0);
  });
});

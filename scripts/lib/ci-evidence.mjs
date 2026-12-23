// A landing runs the suite once (ISS-2093): a job of a green `ci-passed` run that ran covers its tests;
// a skipped job passed having tested nothing, and covers none.

import { check } from './direct-test-run.mjs';
import { CannotRead } from './github-reads.mjs';
import { runIdOf } from './whole-suite.mjs';

export const CI_GATE = 'ci-passed';
const SCOPED_JOB = 'merge-check';
const RUNNER_JOB = 'runner';

const short = (sha) => sha.slice(0, 12);

export function testsFrom({ lane, env }) {
  return lane === 'fast' || env.GITHUB_ACTIONS === 'true' ? 'here' : 'ci';
}

const startIt = (branch) =>
  `Push the commit and open a pull request into ${branch}, or start \`gh workflow run CI --ref <branch> -f base=${branch}\`, then run the merge check again once ${CI_GATE} is green on it`;

export function readCiEvidence(readerOf, { head, branch }) {
  const absent = (why) => ({
    refusal: `CI_EVIDENCE_ABSENT: ${why}, so nothing shows the tests of this commit passed. ${startIt(branch)}`,
    exit: 2,
  });
  try {
    const reader = readerOf();
    const gates = reader
      .checkRunsNamed(head, CI_GATE)
      .filter((c) => c.name === CI_GATE && c.app?.slug === 'github-actions')
      .sort((a, b) => b.id - a.id);
    const decided = gates.find((c) => c.conclusion === 'success' || c.conclusion === 'failure');
    if (!decided) {
      const seen = gates[0]
        ? `${CI_GATE} on ${short(head)} reads ${gates[0].conclusion ?? gates[0].status} (${gates[0].html_url})`
        : `${CI_GATE} has not run on ${short(head)}`;
      return absent(seen);
    }
    if (decided.conclusion === 'failure') {
      return {
        refusal: `CI_EVIDENCE_RED: ${CI_GATE} is red on ${short(head)} (${decided.html_url}). Fix what it names; the commit with the fix gets its own run`,
        exit: 1,
      };
    }
    const runId = runIdOf(decided.html_url);
    if (runId === null) throw new CannotRead(`no run id in ${decided.html_url}`);
    const jobs = new Map(reader.jobs(runId).map((j) => [j.name, j.conclusion ?? null]));
    return { url: decided.html_url.replace(/\/job\/\d+$/, ''), jobs };
  } catch (e) {
    if (!(e instanceof CannotRead)) throw e;
    if (/No commit found/.test(e.message)) return absent(`GitHub holds no commit ${short(head)}`);
    return {
      refusal: `CI_EVIDENCE_UNREADABLE: ${e.message}. The merge check reads ${CI_GATE} through \`gh api\`; give \`gh\` a credential that reads this repository`,
      exit: 2,
    };
  }
}

const COMMAND = '(CI)';

export const takenFromCi = (c) => c.command?.startsWith(COMMAND) ?? false;

export function takeFromCi({ url, jobs }, { unit, integ, crates }) {
  const checks = [];
  const coveredBy = (job) => [SCOPED_JOB, job].find((name) => jobs.get(name) === 'success') ?? null;
  const taken = (name, scope, files, result, job, note) =>
    checks.push(
      check({
        name,
        kind: 'tests',
        scope,
        command: `${COMMAND} job ${job}: ${url}`,
        files,
        result,
        startedAt: Date.now(),
        durationMs: 0,
        note,
      }),
    );
  const split = (name, entries, scopeOf, jobOf, filesOf) =>
    entries.filter((entry) => {
      const job = jobOf(entry);
      const files = filesOf(entry);
      if (files.length === 0) return true;
      const by = coveredBy(job);
      if (by) {
        taken(name, scopeOf(entry), files, 'pass', by, `ran once, in CI's ${by} job`);
        return false;
      }
      const state = jobs.get(job);
      if (name !== 'integration-tests' || state === undefined || state === 'skipped') return true;
      taken(
        name,
        scopeOf(entry),
        files,
        'none',
        job,
        `no pass is claimed: the post-merge job ${job} reads ${state ?? 'running'} on this commit, and ${CI_GATE} does not wait for it`,
      );
      return false;
    });
  const ofCollection = [
    (c) => c.collection.name,
    (c) => c.collection.ciJob,
    (c) => c.files.map((f) => f.test),
  ];
  const rest = {
    unit: split('direct-tests', unit, ...ofCollection),
    integ: split('integration-tests', integ, ...ofCollection),
    crates: split(
      'direct-tests',
      crates,
      (e) => `runner/${e.crate}`,
      () => RUNNER_JOB,
      (e) => [...e.modules.map((m) => m.path), ...e.testTargets.map((t) => t.path)],
    ),
  };
  return { checks, rest };
}

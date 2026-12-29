// The merge-check door's card; its example is a report written by hand, with no script (ISS-2367).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

const SHA = 'c82e7d7c3a339c5035efea3bcbb8b6f45c9510ee';
const HEAD = '9a1f0c3e5b7d2468ace013579bdf2468ace01357';
const HAND_CHECK_IDS = {
  'rebased-on-base': '3f6b2a10-5c1d-4e7a-9b20-6d8e1f4a7c01',
  typecheck: '3f6b2a10-5c1d-4e7a-9b20-6d8e1f4a7c02',
  'direct-tests': '3f6b2a10-5c1d-4e7a-9b20-6d8e1f4a7c03',
} as const;
const handCheck = (
  name: keyof typeof HAND_CHECK_IDS,
  kind: string,
  command: string,
  files: string[],
) => ({
  id: HAND_CHECK_IDS[name],
  kind,
  name,
  scope: 'changed',
  command,
  files,
  result: 'pass',
  durationMs: 4200,
  startedAt: '2026-12-29T09:00:00Z',
});

export const MERGE_CHECK_CARDS = {
  'POST /api/issues/:id/merge-check': {
    purpose: 'Records the merge check run on the change rebased onto its base, before it lands.',
    situations: [
      {
        when: 'a batch’s gate passed over the change rebased onto the latest base',
        do: 'post its report whole on each issue the batch lands, before you mark them',
      },
      {
        when: 'the project has no merge-check script (any language), or MERGE_CHECK_INCOMPLETE names a check',
        do: 'write the report by hand, as the example does: run each check on the change rebased onto the latest base and send one entry each, named exactly `rebased-on-base` (kind `base`, `fail` where the head lacks the base), `typecheck` (kind `typecheck`, your checker or build) and `direct-tests` (kind `tests`, the tests of the touched files); with `delivery.fast: false` also `integration-tests` (kind `tests`), `probes` (kind `probes`) and `verify` (kind `conformance`), result `none` where nothing ran',
        watch:
          'Leave `lane` out: the fast lane is only for a change a person approved in a live preview.',
      },
      {
        when: 'a mark is refused MERGE_CHECK_MISSING',
        do: 'run the merge check at the commit you mark and post its report, then mark again',
      },
    ],
    practice: [
      'Land the commit you checked: a rebase after the check is a new check.',
      'Where the project has a merge-check script, send the report it wrote whole; with none, write the same shape by hand, one entry per check under its exact name and kind.',
      'Give each check a uuid of your own, kept on a resend, and `patchId` from `git diff --binary <base> <head> | git patch-id --stable`.',
    ],
    example: {
      base: { branch: 'main', sha: SHA },
      head: HEAD,
      mode: 'pre-merge',
      touched: [{ path: 'src/galewshot/app.py', change: 'changed' }],
      checks: [
        handCheck('rebased-on-base', 'base', `git merge-base --is-ancestor ${SHA} HEAD`, []),
        handCheck('typecheck', 'typecheck', 'mypy src', ['src/galewshot/app.py']),
        handCheck('direct-tests', 'tests', 'pytest tests/test_app.py', ['tests/test_app.py']),
      ],
      patchId: '5d41402abc4b2a76b9719d911017c592ae1b9f2e',
    },
    redFlag: 'Rebasing again after the check and landing the new head on the old report.',
    family: 'issue-landing',
    audience: ['master', 'run'],
    scenarios: ['a report from a branch behind its base: MERGE_BEHIND_BASE'],
  },
} satisfies Record<string, CapabilityCardBody>;

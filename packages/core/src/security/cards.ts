// The capability cards of the security doors a project's master calls over REST (REQ-149, ISS-2147),
// beside their routes (`routes.ts`).

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const SECURITY_REST_CARDS = {
  'POST /api/projects/:id/security/findings/report': {
    purpose:
      'Records what a security check found and answers which findings are new to the record, the only ones to raise an alert for.',
    situations: [
      {
        when: 'a security check’s script has read its hosts and holds a list of findings',
        do: 'report them with a stable fingerprint each, and print the alert only for the ones answered in `fresh`',
      },
    ],
    practice: [
      'A fingerprint is the same for the same finding on every firing, never a time or a counter; the project must name the check in its `security` block.',
    ],
    example: {
      check: 'edge-log',
      findings: [{ fingerprint: 'edge-log:45.8.68.7:curl/8.22.0', summary: 'curl from a listed net' }],
    },
    redFlag: 'Alerting on every reported finding: an unchanged or acknowledged one must wake nothing.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a security check that alerts once for a finding however often it is read'],
  },
  'GET /api/projects/:id/security/findings': {
    purpose: 'Lists the project’s security findings with their state and who acknowledged them.',
    situations: [
      {
        when: 'a security alert woke the master and it must read what is held',
        do: 'list the findings in state `new`, act on each, then acknowledge it',
      },
    ],
    practice: ['Narrow with `state` and `check`.'],
    example: {},
    redFlag: 'Acknowledging a finding that nobody has looked at.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['the open security findings of a project read before the master acts on them'],
  },
  'POST /api/projects/:id/security/findings/:findingId/acknowledge': {
    purpose: 'Marks one finding acknowledged, so a later report of it wakes nothing.',
    situations: [
      {
        when: 'a finding has been looked at and handled or accepted',
        do: 'acknowledge it; the record keeps who did and when',
      },
    ],
    practice: ['Acknowledging twice is refused SECURITY_FINDING_ALREADY_ACKNOWLEDGED.'],
    example: {},
    redFlag: 'Acknowledging to silence an alert that was not understood.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a handled security finding acknowledged so it stops waking the master'],
  },
  'GET /api/projects/:id/security/iocs': {
    purpose:
      'Reads Forge’s shared list of indicators (nets and user agents) the edge-log and login checks match against.',
    situations: [
      {
        when: 'a check matches log lines or logins against known attacker nets or user agents',
        do: 'read the list with `scope=log` for web and edge logs or `scope=ssh` for logins',
      },
    ],
    practice: ['Only a project whose document holds a `security` block reads it.'],
    example: {},
    redFlag: 'Copying the list into a script: the list is Forge’s, read it each firing.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['an edge-log check reading the shared indicator list instead of its own copy'],
  },
} satisfies Record<string, CapabilityCardBody>;

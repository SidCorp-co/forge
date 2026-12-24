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
      findings: [
        { fingerprint: 'edge-log:45.8.68.7:curl/8.22.0', summary: 'curl from a listed net' },
      ],
    },
    redFlag:
      'Alerting on every reported finding: an unchanged or acknowledged one must wake nothing.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a security check that alerts once for a finding however often it is read'],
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
} satisfies Record<string, CapabilityCardBody>;

// The capability card of the monitoring door a project's master calls over REST (ISS-1251), beside
// its route (`project-routes.ts`), keyed by the door as the published contract lists it and built
// into the door catalog by `mcp/rest-cards.ts`. Written from the monitoring guide and ISS-1225, which
// moved production monitoring onto the Prometheus integration.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const MONITORING_REST_CARDS = {
  'POST /api/projects/:id/monitoring/agent-token': {
    purpose: 'Mints the token a project’s host agent pushes its internal metrics to Forge with.',
    situations: [
      {
        when: 'a port the monitoring server cannot reach must be watched on the project’s host',
        do: 'mint the token as a project admin and put it in a file on the host, readable by the agent only',
      },
    ],
    practice: [
      'It is shown once and a new one replaces the old; the agent runs on the host, never in the repo.',
    ],
    example: {},
    redFlag: 'Putting the minted token in a file other users on the host can read, or in the repo.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a project host’s agent token kept in a file only the agent reads'],
  },
  'GET /api/projects/:id/monitoring/query': {
    purpose:
      'Reads back a series of the project’s own from its Prometheus connection, instant or range, so an alert’s cause is read before a shell is asked for.',
    situations: [
      {
        when: 'a host-load or host-disk issue is handed to you and the pane has no host shell',
        do: 'query the metric with forge_project="<slug>" in the selector, then a range over the hour before the alert',
      },
    ],
    practice: [
      'The answer is Prometheus’ own; a series of another project is refused, and so is any call that is not a GET.',
    ],
    example: { query: 'node_load1{forge_project="forge"}' },
    redFlag:
      'Asking for a host shell, or a raw Prometheus, before reading the project’s own series here.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a host-load alert read from its own series before any shell is asked for'],
  },
} satisfies Record<string, CapabilityCardBody>;

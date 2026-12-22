import type { TaughtGuide } from './types.js';

/** ISS-1225: production monitoring is a Prometheus integration, never code in a project. */
export const MONITORING_GUIDE: TaughtGuide = {
  slug: 'monitoring',
  audience: 'agent',
  title: 'Monitoring: watch production on Prometheus',
  index: { gives: 'Prometheus connection, targets, rules', when: 'you need production monitoring' },
  summary:
    "Connect the Prometheus you run to Forge, follow the connection's setup list until its readiness reads clean, bind the project with role `monitoring` and register its targets and rules there; a breach that lasts past its `for` arrives as one feedback item. Internal ports reach it through a Prometheus agent on the project's host. Never a hand-built watch.",
  version: 4,
  taught: true,
};

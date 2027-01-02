// Cards of the Coolify doors past an existing target (ISS-2427, REQ-168), spread into `cards.ts`,
// and the situation every Coolify card naming one app shares.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const NAMES_THE_APP: CapabilityCardBody['situations'] = [
  {
    when: 'the project has several Coolify bindings, or the binding deploys several applications',
    do: 'send `integrationId` where the project holds several bindings and `resourceUuid` where the binding deploys several applications, in the body',
    watch:
      'leaving out a needed one is refused COOLIFY_INTEGRATION_UNRESOLVED or COOLIFY_TARGET_UNRESOLVED, naming what to send, with nothing written',
  },
  {
    when: 'you name the app in the body',
    do: '`integrationId` is the deploy binding’s id, never the connection’s; `resourceUuid` is one application that binding deploys; both read at GET /api/projects/:projectId/integrations/coolify (`integrations[].id`, `integrations[].targets[].resourceUuid`)',
  },
];

export const COOLIFY_RESOURCE_CARDS = {
  'POST /api/projects/:projectId/integrations/coolify/applications/templated': {
    purpose:
      'Creates a Coolify application from one the project’s binding deploys, on its server, and binds it.',
    situations: [
      ...NAMES_THE_APP,
      {
        when: 'the project needs a second application like a bound one (a blue/green pair, a worker)',
        do: 'send `from` (the bound app’s resourceUuid), the new `name`, its own `domains`, and the healthCheck and rolling it needs; Coolify copies the build pack, variables and health check',
        watch:
          'an app the binding does not deploy is refused COOLIFY_APPLICATION_NOT_BOUND, a `server` other than the template’s COOLIFY_SERVER_NOT_BOUND; where the project’s tier policy holds it, TIER_ACT_EXCEEDS',
      },
    ],
    practice: [
      'A write on production is made and recorded; on TIER_ACT_EXCEEDS, ask the person in the room for their word and record it at POST …/support/tier-approvals.',
      'It is created undeployed: check its variables on the env door, then deploy it.',
      'The answer’s rolling.blockers name what still stops a zero-downtime replace.',
    ],
    example: {
      from: 'crmapp00000000000000000a',
      name: 'crm-blue',
      domains: ['https://blue.crm.example.com'],
      healthCheck: { enabled: true, path: '/health', port: 3000 },
      rolling: { drainSeconds: 10 },
    },
    redFlag: 'Asking a person with Coolify access to clone the app by hand, so nothing binds it.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['sid-growth’s second application for zero-downtime deploys: FB-1849'],
  },
  'PATCH /api/projects/:projectId/integrations/coolify/settings': {
    purpose:
      'Sets a bound Coolify application’s health check and rolling replace, answered with what it reads at.',
    situations: [
      ...NAMES_THE_APP,
      {
        when: 'a deploy should replace the container without downtime, or the health check is wrong',
        do: 'send healthCheck (enabled, path, port, interval…) and rolling (drainSeconds, stopGraceSeconds); read rolling.ready and its blockers in the answer',
        watch:
          'an app the binding does not deploy is refused COOLIFY_APPLICATION_NOT_BOUND; where the project’s tier policy holds it, TIER_ACT_EXCEEDS',
      },
    ],
    practice: [
      'Read first with GET …/integrations/coolify/settings; only the fields you send change.',
    ],
    example: { healthCheck: { enabled: true, path: '/health' }, rolling: { drainSeconds: 5 } },
    redFlag: 'Calling a deploy zero-downtime while rolling.blockers is not empty.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['sid-growth’s health check and rolling replace: FB-1849'],
  },
  'POST /api/projects/:projectId/integrations/coolify/backups': {
    purpose: 'Schedules a backup of a database the project’s Coolify binding names.',
    situations: [
      {
        when: 'a bound database needs a scheduled backup',
        do: 'send `database` (its label or uuid from GET …/integrations/coolify `databases`), a `frequency` (cron or daily) and runNow for a first one at once',
        watch:
          'a database the binding does not name is refused COOLIFY_DATABASE_NOT_BOUND: a project admin adds it under target.databases of the binding; where the tier policy holds it, TIER_ACT_EXCEEDS',
      },
    ],
    practice: [
      'Run one now with POST …/backups/:backup/run and read its result at GET …/backups/:backup/runs.',
    ],
    example: { database: 'main', frequency: 'daily', keepLocally: { amount: 7 } },
    redFlag: 'Calling the backup done before a run reads success.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['sid-growth’s scheduled Postgres backup: FB-1849'],
  },
  'POST /api/projects/:projectId/integrations/coolify/backups/:backup/run': {
    purpose: 'Takes one backup of a bound database’s schedule now.',
    situations: [
      {
        when: 'you need a fresh backup run (before a restore test or a risky change)',
        do: 'send the `database`, then read the run’s status at GET …/backups/:backup/runs',
        watch: 'a backup that is not the database’s is refused COOLIFY_BACKUP_UNKNOWN',
      },
    ],
    practice: ['A run reads success with its file and size; only such a run can be restored.'],
    example: { database: 'main' },
    redFlag: 'Restoring or reporting before the run reads success.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a backup run read to success before its test restore: FB-1849'],
  },
  'POST /api/projects/:projectId/integrations/coolify/restores': {
    purpose:
      'Restores one backup run of a bound database into a scratch database the binding names.',
    situations: [
      {
        when: 'a backup must be proven restorable',
        do: 'send database, backup, run (a run that read success) and `into`, a database bound with scratch: true on the same server; then read GET …/restores/:activityId?into= until succeeded is true or false',
        watch:
          'into the source or a database not marked scratch is refused COOLIFY_RESTORE_NOT_SCRATCH, one on another server COOLIFY_RESTORE_ACROSS_SERVERS, a run that did not succeed COOLIFY_BACKUP_RUN_UNKNOWN; nothing is restored',
      },
    ],
    practice: [
      'postgresDatabase with createDatabase restores into a fresh database inside the scratch one.',
    ],
    example: {
      database: 'main',
      backup: 'bk-uuid',
      run: 'run-uuid',
      into: 'scratch',
      postgresDatabase: 'restore_check',
      createDatabase: true,
    },
    redFlag: 'Restoring into the database the project serves from to test a backup.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['sid-growth’s test restore into a scratch database: FB-1849'],
  },
} satisfies Record<string, CapabilityCardBody>;

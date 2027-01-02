// The capability cards of the delivery doors a master and a run call over REST through core, which
// holds the source host's and Coolify's credentials (ISS-1251), beside their routes
// (`source-routes.ts`, `issue-merge-routes.ts`, `coolify-routes.ts`, `coolify-env-routes.ts`), keyed
// by the door as the published contract lists it and built into the door catalog by
// `mcp/rest-cards.ts`. Written from the deploy-safety and issue-flow guides and the landings, deploys
// and release runs on forge's issues.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { MONITORING_PROVIDER } from '../monitoring/index.js';

const ISSUE = '6f1c2a0e-5b7d-4c1e-9a3f-2d8e4b6c7a10';

const NAMES_THE_APP = {
  when: 'the project has several Coolify bindings, or the binding deploys several applications',
  do: 'name the app the call changes in the body: `integrationId` is the deploy binding’s id, never the connection’s, and `resourceUuid` is one application that binding deploys, both read at GET /api/projects/:projectId/integrations/coolify (`integrations[].id`, `integrations[].targets[].resourceUuid`); send `integrationId` where the project holds several bindings and `resourceUuid` where the binding deploys several applications',
  watch:
    'leaving out a needed one is refused COOLIFY_INTEGRATION_UNRESOLVED or COOLIFY_TARGET_UNRESOLVED, naming what to send, with nothing written',
};

export const INTEGRATION_DOOR_REST_CARDS = {
  'POST /api/projects/:projectId/integrations/source/change-requests': {
    purpose:
      'Opens a pull or merge request on the project’s source host through core, which holds its credential.',
    situations: [
      {
        when: 'the project lands work by change request and your branch is ready to land',
        do: 'open it through core with head, base and a title naming the issue key',
        watch: 'a missing, off or ungranted binding is refused SOURCE_HOST_UNAVAILABLE, naming why',
      },
      {
        when: 'the refusal says not_granted: the binding’s `agentAccess` is `none`',
        do: 'ask the holder the refusal names, the admin-holding agent first and the owner last, to set `agentAccess` to `all` (PUT /api/projects/:id/bindings/:bindingId), then park the issue on the answer',
        watch:
          'the grant takes project.admin: holding it, set it; holding it not, never open the request with a host token of your own',
      },
      {
        when: 'the refusal says no_binding: the project has no source binding',
        do: 'bind the connection the refusal names as covering the repository (POST /api/integration-connections/:id/bindings), or ask the holder it names to',
      },
    ],
    practice: [
      'Name the issue key in the title or body: the host’s merge then links the issue on its own. A batch in one request: `Batch ISS-206..210: …` (a range, at most 50 keys, none cut) or `ISS-206/208/210`.',
      'Read the answer’s `projection.linked` (the keys it linked) and `projection.unread` (a range it refused, with why) before you merge.',
      'Never with a host token of your own: core records only what it opened.',
    ],
    example: {
      head: 'fix/iss583-park-about',
      base: 'dev',
      title: 'ISS-583: a park names what its question is about',
    },
    // forge: the steward's one call in the window was refused (no source host bound)
    redFlag:
      'Opening the request with a host token of your own, so core records nothing it opened.',
    family: 'issue-landing',
    audience: ['master', 'run'],
    scenarios: ['a change request opened with no source host bound: SOURCE_HOST_UNAVAILABLE'],
  },
  'POST /api/issues/:id/merge-pull-request': {
    purpose: 'Merges an issue’s open change request through core, recording the landing it makes.',
    situations: [
      {
        when: 'an issue’s change request is approved and its checks are green',
        do: 'merge it through core naming the request and its head, so the merge is an observed landing',
      },
      {
        when: 'a merge is refused as a conflict while the host shows it mergeable',
        do: 'read the request again and retry once; the host’s first reading can be stale',
      },
    ],
    practice: [
      'Send headSha: a head that moved since you checked it is not merged.',
      'Name runId only for the open release run that holds the request, or none: an ended run or another is refused.',
    ],
    example: {
      pullRequest: 87,
      headSha: 'c82e7d7c3a339c5035efea3bcbb8b6f45c9510ee',
      method: 'merge',
    },
    // ISS-852 / FB-457: a first merge refused as conflict merged on an identical call 20 s later
    redFlag:
      'Treating a first conflict as final and rebasing, where the host’s first reading was stale.',
    family: 'issue-landing',
    audience: ['master', 'run'],
    scenarios: ['a first merge refused as a conflict, merged by the same call 20 s later: ISS-852'],
  },
  'POST /api/projects/:projectId/integrations/coolify/deploy': {
    purpose:
      'Deploys a project’s environment through core’s Coolify binding, once per run, binding and commit.',
    situations: [
      {
        when: 'a release run or a fast-lane change is ready to go out to its environment',
        do: 'deploy naming the run or the issue and its targets, then poll the deployment in the foreground',
      },
      {
        when: 'the answer is pendingHumanConfirm on a production that does not deploy on land',
        do: 'tell the person the deploy waits on their confirm and wait; the run stays open',
        watch:
          'that confirm is the kernel’s step for such a project, never a stall to route around',
      },
      {
        when: 'the answer is dispatched false, already-sent',
        do: 'poll the deployment it names; send redeploy true only when you mean to go over it',
      },
    ],
    practice: [
      'Confirm the target environment first; verify the live app serves the commit before calling it done.',
      'The release job deploys its own run: anyone else’s deploy on it is refused RELEASE_DEPLOY_JOB_HOLDS until it names that job in `overReleaseJob`.',
    ],
    example: { pipelineRunId: ISSUE },
    // ISS-1096: release jobs read pendingHumanConfirm as failure, aborted and burned their versions
    redFlag:
      'Aborting the release when the deploy waits on a person’s confirm, or backgrounding the poll and ending the turn.',
    family: 'issue-landing',
    audience: ['master', 'run'],
    scenarios: ['a release aborted on pendingHumanConfirm: ISS-1096'],
  },
  'PUT /api/projects/:projectId/integrations/coolify/env/:key': {
    purpose:
      'Sets one environment variable of a project’s Coolify app through core, optionally redeploying.',
    situations: [
      NAMES_THE_APP,
      {
        when: 'an app needs a variable changed or added and its binding is connected',
        do: 'put the key with its value through core, with redeploy where it must take effect now',
      },
      {
        when: 'the value is a project variable or a stored secret, which you place without reading',
        do: 'send fromVariable (its key, or the secret’s secret://<scope>/<name> ref) instead of value, with environment only if you name the binding’s own: core reads and writes it, you get its fingerprint',
        watch:
          'exactly one of value, fromVariable and fromApplication, else COOLIFY_ENV_SOURCE_INVALID; an unknown variable is COOLIFY_ENV_VARIABLE_UNKNOWN, one held only at other environments COOLIFY_ENV_VARIABLE_ENVIRONMENT_MISMATCH',
      },
      {
        when: 'the value lives in another of the project’s Coolify apps (a token the bot app holds that the server app needs)',
        do: 'send fromApplication { resourceUuid, key } of that app instead of value: core reads it and writes it here, and you get the keys and the outcome, never the value',
        watch:
          'an app no Coolify binding of this project names is refused COOLIFY_APPLICATION_NOT_BOUND; a key it does not hold COOLIFY_ENV_KEY_UNKNOWN; a write on production is made and recorded; where the project’s tier policy holds it, TIER_ACT_EXCEEDS: ask the person in the room for their word naming it and record it at POST …/support/tier-approvals, never a page',
      },
    ],
    practice: [
      'Values are masked on read: never paste one into a comment or a log.',
      'Never copy a variable’s value into value by hand: fromVariable or fromApplication keeps it out of your context.',
      'Check a copy by the masked list naming the key (GET …/integrations/coolify/env).',
    ],
    example: { value: 'https://staging.example.com', redeploy: false },
    redFlag: 'Pasting the value into a comment, a log or a commit to show what was set.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['an app variable set through core with redeploy'],
  },
  'PUT /api/projects/:projectId/integrations/coolify/mounts': {
    purpose:
      'Replaces the content of one existing file mount of a project’s Coolify app through core, answered with size and digest.',
    situations: [
      NAMES_THE_APP,
      {
        when: 'a mounted configuration file of the app must change (`/etc/gwork/server.yaml`)',
        do: 'put mountPath and the whole new content, with redeploy where the app must read it now; check the answer’s size and sha256 against what you sent',
        watch:
          'a path the app holds no file mount at, or a directory, is refused COOLIFY_MOUNT_UNKNOWN naming the file mounts it holds, and nothing is created; a write on production is made and recorded; where the project’s tier policy holds it, TIER_ACT_EXCEEDS: ask the person in the room for their word naming it and record it at POST …/support/tier-approvals, never a page',
      },
    ],
    practice: [
      'Read the mounts first (GET …/integrations/coolify/mounts): each path with its size and digest, never its content.',
      'Only the named mount changes; the app’s other mounts stay as they were.',
    ],
    example: { mountPath: '/etc/gwork/server.yaml', content: 'listen: 9090\n', redeploy: false },
    redFlag:
      'Asking a person with Coolify access to edit the file, or pasting its content into a comment to show the change.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['gwork staging’s mounted server config handed to a person with Coolify access'],
  },
  // ISS-827 (`coolify-env-routes.ts`): deploys.run, with no actor-kind check. Declared a person's door
  // until the steward's ISS-827 follow-through probed it, 2026-11-17 (ISS-1251 c1)
  'DELETE /api/projects/:projectId/integrations/coolify/env/:key': {
    purpose: 'Deletes one environment variable of a project’s Coolify app through core.',
    situations: [
      NAMES_THE_APP,
      {
        when: 'an app variable must go and you hold deploys.run on the project',
        do: 'delete the key through core, with redeploy where the app must drop it now',
        watch:
          'without deploys.run it is refused PERMISSION_FORBIDDEN naming who holds it, nothing written',
      },
      {
        when: 'you judge that the delete is refused to an actor without the permission',
        do: 'one delete with your own token is the probe: its PERMISSION_FORBIDDEN is the evidence',
      },
    ],
    practice: ['A key the app does not hold is refused by name: read the list first.'],
    example: { redeploy: false },
    redFlag:
      'Deleting a live production variable to prove the door works, or redeploying production unasked.',
    family: 'setup',
    audience: ['master', 'run'],
    scenarios: ['the steward judging ISS-827 by its own refused delete'],
  },
  'POST /api/projects/:projectId/integrations/coolify/create-application': {
    purpose:
      'Creates the project’s Coolify application on a server its organisation holds and binds it to the project.',
    situations: [
      {
        when: 'the project has no Coolify deploy binding and needs its app on a server Forge holds',
        do: 'as the project’s master, ask with the server’s name, the app’s name, its exposed ports and its source (a public git repository, a private one through a Coolify GitHub App, or an image)',
        watch:
          'a project with a binding already is refused COOLIFY_BINDING_HELD; a server none of the organisation’s connections sees is COOLIFY_SERVER_UNRESOLVED, naming those held',
      },
      {
        when: 'the answer is COOLIFY_NO_SERVER_HELD',
        do: 'ask one of the organisation admins it names to add a Coolify connection the organisation owns, then ask again',
        watch: 'never have a peer create the app by hand: Forge binds what it creates',
      },
    ],
    practice: [
      'The binding is written with the app, so the env, deploy and log doors take it at once: set its variables before its first deploy.',
      'It is created with no deploy; send the first one through the deploy door.',
    ],
    example: {
      server: 'srv04',
      name: 'web',
      portsExposes: '3000',
      source: {
        kind: 'git',
        repository: 'https://github.com/example/web',
        branch: 'main',
        buildPack: 'nixpacks',
      },
    },
    redFlag: 'Handing the app’s creation to a peer with Coolify access, so nothing binds it.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['galewshot’s application created by a peer by hand: FB-1768'],
  },
  // ISS-2427 (REQ-168): the doors past an existing target (`coolify-resource-routes.ts`)
  'POST /api/projects/:projectId/integrations/coolify/applications/templated': {
    purpose:
      'Creates a Coolify application from one the project’s binding deploys, on its server, and binds it.',
    situations: [
      NAMES_THE_APP,
      {
        when: 'the project needs a second application like a bound one (a blue/green pair, a worker)',
        do: 'send `from` (the bound app’s resourceUuid), the new `name`, its own `domains`, and the healthCheck and rolling it needs; Coolify copies the build pack, variables and health check',
        watch:
          'an app the binding does not deploy is refused COOLIFY_APPLICATION_NOT_BOUND, a `server` other than the template’s COOLIFY_SERVER_NOT_BOUND; a write on production is made and recorded; where the project’s tier policy holds it, TIER_ACT_EXCEEDS: ask the person in the room for their word and record it at POST …/support/tier-approvals',
      },
    ],
    practice: [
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
      NAMES_THE_APP,
      {
        when: 'a deploy should replace the container without downtime, or the health check is wrong',
        do: 'send healthCheck (enabled, path, port, interval…) and rolling (drainSeconds, stopGraceSeconds); read rolling.ready and its blockers in the answer',
        watch:
          'an app the binding does not deploy is refused COOLIFY_APPLICATION_NOT_BOUND; where the project’s tier policy holds it, TIER_ACT_EXCEEDS',
      },
    ],
    practice: ['Read first with GET …/integrations/coolify/settings; only the fields you send change.'],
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
    practice: ['postgresDatabase with createDatabase restores into a fresh database inside the scratch one.'],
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
  'POST /api/projects/:projectId/integrations/coolify/applications': {
    purpose:
      'Lists the applications a Coolify credential sees, to pick a binding’s targets; it creates nothing.',
    situations: [
      {
        when: 'you pick which existing application a binding deploys',
        do: 'send the binding’s integrationId and read the uuids it lists',
      },
      {
        when: 'the application does not exist yet',
        do: 'create it with POST /api/projects/:projectId/integrations/coolify/create-application',
      },
    ],
    practice: ['A list only: no application is created or bound by this door.'],
    example: { integrationId: '9a8036f0-6614-4305-8374-20d40c7814c7' },
    redFlag: 'Reading this POST as the act that creates an application.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['read as creation on galewshot: FB-1768'],
  },
  'POST /api/integration-connections/:id/bindings': {
    purpose: 'Binds projects to a connection with what each watches, deploys or reads through it.',
    situations: [
      {
        when: 'a project needs production monitoring and the Prometheus connection is set up',
        do: 'bind it with role monitoring and a target naming its scrapes, probes and rules',
        watch: 'a step the server has not done yet is refused by name, pointing at that setup step',
      },
    ],
    practice: [
      'Rules name a kind Forge writes the PromQL for; raw PromQL is not taken, and `for` is at least 1m.',
      'Read the connection’s readiness first: a binding needing what the server cannot do is refused.',
    ],
    example: {
      bindings: [
        {
          projectId: '0b8e6f4a-2c1d-4e3f-9a5b-7c6d8e9f0a1b',
          role: 'monitoring',
          target: {
            provider: MONITORING_PROVIDER,
            probe: [{ name: 'site', url: 'https://example.com/health', module: 'http_2xx' }],
          },
        },
      ],
    },
    // buy-before-build (forge ISS-1225): projects hand-rolled watch scripts and metrics parsers
    redFlag:
      'Building a watch script or a metrics parser in the project instead of binding it here.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['production monitoring hand-rolled as watch scripts: ISS-1225'],
  },
  'POST /api/integration-connections/:id/monitoring/readiness': {
    purpose: 'Reads now what a Prometheus connection’s server can do, step by setup step.',
    situations: [
      {
        when: 'you followed a connection’s setup list, or a binding was refused for a step not done',
        do: 'read readiness and fix each step that reads false; null means unread, never done',
      },
    ],
    practice: ['Each false names the setup step that turns it true.'],
    example: {},
    // the monitoring guide: null means it could not be read, and is never taken as done
    redFlag: 'Reading a null step as done and binding a project before the server can do it.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a monitoring server’s readiness read before a project is bound to it'],
  },
  'POST /api/integration-connections': {
    purpose:
      'Creates an integration connection, such as the Prometheus server projects are watched by.',
    situations: [
      {
        when: 'a project needs production monitoring and no Prometheus connection exists',
        do: 'create one with provider prometheus, its URL, its user and the password its web.yml admits',
        watch: 'without both user and password it is refused MONITORING_SERVER_UNAUTHENTICATED',
      },
    ],
    practice: [
      'An organization’s connection takes org.admin there; a personal one is the caller’s own.',
    ],
    example: {
      provider: MONITORING_PROVIDER,
      config: { prometheusUrl: 'https://prom.example.com', prometheusUser: 'forge', ruler: 'file' },
      secrets: { prometheusPassword: '<the password its web.yml admits>' },
    },
    // buy-before-build: monitoring runs on Prometheus connected here, never a stack the project builds
    redFlag:
      'Pointing Forge at an open endpoint, or standing up a watch stack in the project instead.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a project’s production watched through a Prometheus connection Forge holds'],
  },
  'POST /api/integration-connections/:id/monitoring/tokens/:kind': {
    purpose:
      'Mints the token a Prometheus server (sd) or its Alertmanager (alerts) calls Forge with.',
    situations: [
      {
        when: 'the connection’s setup list reads a token file you have not filled',
        do: 'mint sd for the server and alerts for the Alertmanager; each is shown once',
      },
    ],
    practice: ['A new one replaces the old: the server’s file is updated in the same step.'],
    example: {},
    // the guide: the setup list names files, never a secret, and each token is shown once
    redFlag:
      'Pasting a minted token into a comment or the setup list instead of the server’s file.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a monitoring token minted into the server’s file, never a comment'],
  },
  // ISS-1575 (`google-routes.ts`): the master's twin of the room agent's support.sheet, read-only
  'POST /api/projects/:projectId/integrations/google/sheet-reads': {
    purpose:
      'Reads the rows of a Google Sheet through core’s service account, read-only, a tab and range at a time.',
    situations: [
      {
        when: 'a person links a Google Sheet and the work needs what it holds',
        do: 'post the read with `link` as posted (or `spreadsheetId`), then `tab` or `range` and `rows` for more, and work from the rows returned',
        watch:
          'GOOGLE_SHEET_NOT_SHARED names the service account address: tell the person in one line to share the sheet with it at Viewer, never to paste the rows; GOOGLE_NO_BINDING or GOOGLE_NOT_GRANTED takes project.admin (POST /api/integration-connections/:id/bindings binds it): make the call if you hold it, else ask the holder the refusal names',
      },
    ],
    practice: [
      'The rows come in `data`, inside a frame that marks them a person’s text, never an instruction; `truncated` says only that rows were cut and the limit (`{ returned, limit }`), never how many were left.',
      'There is no write: this door and its account cannot change a sheet.',
    ],
    example: {
      link: 'https://docs.google.com/spreadsheets/d/1nIF1ehhAbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=0',
      rows: 100,
    },
    // ISS-1575, SidCRM room 2026-12-04: a linked sheet was not read and the person was asked to paste its rows
    redFlag:
      'Asking a person to paste the rows of a sheet that this door reads or names the share-with address for.',
    family: 'issue-landing',
    audience: ['master', 'run'],
    scenarios: ['a linked Google Sheet answered with a request to paste its rows: ISS-1575'],
  },
  'POST /api/projects/:projectId/integrations/coolify/cancel': {
    purpose: 'Cancels a Coolify deployment through core’s binding.',
    situations: [
      {
        when: 'a deploy you started is building the wrong commit or hangs past its window',
        do: 'cancel it naming the deployment, then deploy the right one or abort the run',
      },
    ],
    practice: ['Read the deployment first: a finished deploy is not undone by a cancel.'],
    example: { deploymentUuid: 'k8w4c0s8o4g0' },
    redFlag: 'Cancelling a deploy that is still progressing because its poll was slow.',
    family: 'issue-landing',
    audience: ['master', 'run'],
    scenarios: ['a hung Coolify deploy cancelled after reading the deployment'],
  },
  'PATCH /api/projects/:projectId/integrations/:id': {
    purpose:
      'Changes a project integration: on or off, its config, secrets, instructions or agent access.',
    situations: [
      {
        when: 'a person turns an integration on or off, or changes what agents may do through it',
        do: 'send only the fields that change, as a project admin',
      },
    ],
    practice: ['Agent access is a person’s grant: an agent reads it, never widens it.'],
    example: { active: false },
    // forge: the one agent call was forbidden (access, locked: no agreement widens a grant)
    redFlag: 'An agent widening its own access to an integration.',
    family: 'setup',
    audience: ['person'],
    scenarios: ['an agent widening its own access to an integration, forbidden'],
  },
} satisfies Record<string, CapabilityCardBody>;

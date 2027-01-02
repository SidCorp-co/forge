// The capability cards of the server catalogue doors a project's master calls over REST (ISS-1847),
// beside their routes (`routes.ts`), keyed by the door as the published contract lists it and built
// into the door catalog by `mcp/rest-cards.ts`.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import { SERVER_ACCESS_LIMITS } from '@forge/contracts/servers';

export const SERVERS_REST_CARDS = {
  'POST /api/projects/:id/servers/resolve': {
    purpose:
      'Says whether a machine may be addressed by this project’s commands, refusing an undeclared project or another project’s machine by name.',
    situations: [
      {
        when: 'an operational step names a machine and you are not sure it is declared for the project',
        do: 'resolve the name first; a refusal names the rule, so read it instead of asking the owner for access',
      },
    ],
    practice: [
      'It changes nothing and shows what the machine allows, which of it waits for an approval, and who holds it; a row holds no secret.',
    ],
    example: { server: 'hub-api' },
    redFlag: 'Asking the owner for a machine’s address or key before resolving its name.',
    scenarios: ['a master asked the owner for a machine’s address before resolving its name'],
    family: 'setup',
    audience: ['master'],
  },
  'POST /api/projects/:id/servers/commands': {
    purpose:
      'Orders a named command on one of the project’s machines; it runs at once and is recorded, unless the project’s own tier policy holds it.',
    situations: [
      {
        when: 'a deploy of a docker service names a tag',
        do: 'send params.version as an image tag (v1.4.2, 2024-12-01.3; never latest); an invalid tag is refused SERVER_COMMAND_VERSION_INVALID and nothing is written',
      },
      {
        when: 'a variable has to go, not change',
        do: 'send set_env with params.unset, a list of names; env and unset may come together, a name in both is refused',
      },
      {
        when: 'a command has to run in a service (a migration, a script, a look at a file)',
        do: 'order exec with params.command as words: a read-only argv (ls, tail, migrate:status, --version) is a read, any other a write; a credential in it is refused SERVER_COMMAND_PARAM_SECRET, and migrate:fresh, migrate:reset, migrate:refresh, db:wipe and rm -r on / SERVER_COMMAND_ARGV_DENYLISTED, whoever approves. A value it prints that must become a secret is never read back: order it with stdoutSecret { scope, name }, and whoever runs it reports the output as `stdout`, never in `result`',
      },
      {
        when: 'an order answers waiting_approval: the project’s own tier policy holds it',
        do: 'ask an approver of the machine in the room for their word naming it, record it at POST …/support/tier-approvals { act: "write", resource: { kind: "server", name } }, then order the same again; never send them to a page',
      },
      {
        when: 'the project needs a new service on a docker machine (a monitoring agent)',
        do: 'order add_service with params { name, image, ports?, volumes?, files?: [{ path, mount, content }], env?, networks?, basicAuth?: { host, user, password } }, each secret named secret://scope/name; a production machine is refused SERVER_SERVICE_PROD_ACT_REFUSED. Once it succeeds the service is the project’s: later orders name it as service, with the target its result names',
      },
      {
        when: 'a service an add_service created has to go',
        do: 'order remove_service with params { name }: its container, files and record go; a service no add created is refused SERVER_SERVICE_NOT_ADDED, and a production machine is refused by name',
      },
    ],
    practice: [
      'Each action takes only its typed fields, no free text; a refusal (SERVER_COMMAND_PARAM_SHAPE) names the kind, action, field and legal shapes. set_env values are typed (number, boolean, enum, URL, path, host, IP list, image, secret://name, secret://scope/name); set_command and exec take any argv.',
      'A name the machine does not hold is refused by the agent AGENT_ENV_NOT_HELD, and a secret://name its agent holds no value for fails AGENT_HELD_VALUE_UNRESOLVED, writing nothing; values are never listed back.',
      'The history row keeps names before and after.',
    ],
    example: {
      server: 'epod',
      action: 'set_env',
      params: { target: 'epod-api', unset: ['OLD_FLAG'] },
    },
    redFlag:
      'Putting a credential, or any value of an unlisted shape, in params; it is refused, and the vault holds the secret (order it as secret://name, or secret://scope/name once a person stores it in the project).',
    scenarios: ['a master put a credential in a server order’s params'],
    family: 'setup',
    audience: ['master'],
  },
  'POST /api/projects/:id/servers/access-grants': {
    purpose:
      'Asks for scoped access on one of the project’s machines: a read-only database account, an app token, an ssh certificate, or an hour of host root.',
    situations: [
      {
        when: 'an agent needs a look inside a docker, coolify or k8s service that no declared read or data read answers',
        do: 'ask for kind root_session with scope { reason }; once active it mints no credential and is never claimed: POST projects/<id>/servers/sessions { grantId } opens it and POST projects/<id>/servers/session-lines orders each line, a read-only line running at once',
      },
      {
        when: 'an agent has work on a host machine',
        do: 'order it with POST projects/<id>/servers/commands; an agent’s root_session on a host is refused SERVER_ACCESS_KIND_UNSUPPORTED, since core runs no session line there',
      },
      {
        when: 'an agent deploys or reads the logs of its own coolify app',
        do: 'ask for kind app_token with scope { apps: [<service name>] } and expiresAt, then call the broker doors under it',
      },
      {
        when: 'a person needs a shell or a database login of their own',
        do: 'a person asks for ssh_cert (servers.shell, no approval) or db_readonly { database }, each read on the host; host root for a person is a root_session too',
      },
    ],
    practice: [
      `A root_session reason is prose of two words at least, up to ${SERVER_ACCESS_LIMITS.reason} characters: an issue key, a date (28/12), a version and a name like crm_app are taken; a token, URL or credential is refused SERVER_ACCESS_SCOPE_DENIED.`,
      `A grant, an agent’s or a person’s own, is approved at once and recorded unless the tier policy holds it for an approver. root_session and ssh_cert last ${SERVER_ACCESS_LIMITS.rootSessionMinutes} min, others ${SERVER_ACCESS_LIMITS.maxDays} days at most.`,
      'The answer’s grant.use says how a root_session is used on that machine; a writing exec line goes to the command door, held only where the tier policy holds it, and a writing kubectl line is refused.',
    ],
    example: {
      server: 'rke2',
      service: 'adminhub-api',
      kind: 'root_session',
      scope: { reason: 'check the crm_app role grants changed on 28/12' },
    },
    redFlag:
      'Claiming an approved root_session, or waiting for its handle: a root session has no credential, and its session door is how it is used.',
    scenarios: ['an agent claimed its approved root session and found no way in'],
    family: 'setup',
    audience: ['master', 'run'],
  },
  'POST /api/projects/:id/servers/data-reads': {
    purpose:
      'Reads the project’s own production store by name, read-only, answered in the call: a site’s status, a site’s orders, the system-alerts log.',
    situations: [
      {
        when: 'a step needs what production holds about a site now',
        do: 'send { read: site_status, site: its name or id }; site_orders takes the id it answered; system_alerts lists the open ones, site and state: all optional',
      },
      {
        when: 'the project has several services to read',
        do: 'name one in `service`; the refusal SERVER_SERVICE_REQUIRED lists them',
      },
    ],
    practice: [
      'SQL, a write or another table is refused SERVER_DATA_READ_UNLISTED, and a field it does not take by name. Rows carry no customer, amount or token.',
      'data.state other than succeeded gave no rows: AGENT_DATA_READS_UNDECLARED means the host’s operator has not declared the service’s `dataReads` in the infra agent’s config. Say the check was not made, never what you expected it to say.',
      'It runs in the app the project already owns, over that app’s connection, in a read-only transaction; each read leaves a history row.',
    ],
    example: { read: 'site_status', site: 'MefYu', service: 'hub-cnw' },
    redFlag:
      'Ordering exec to run a query, or asking a person for a dump, for what one of these reads answers.',
    scenarios: ['a master asked for a shell to read a site’s status'],
    family: 'setup',
    audience: ['master'],
  },
  'POST /api/projects/:id/servers/reads/:name': {
    purpose:
      'Runs an app-level read the project declared for its own service (an artisan or ops read) by name, read-only, answered in the call with the output scrubbed.',
    situations: [
      {
        when: 'a production question needs a look from inside the app (a queue size, a pool check)',
        do: 'GET /api/projects/:id/servers/reads lists the declared names and what each reads; POST the name with an empty body',
      },
      {
        when: 'the read you need is not declared',
        do: 'the refusal SERVER_READ_UNDECLARED lists the declared names; a project admin adds one under `serviceReads` in the project document, and an argv the exec door never runs is refused there',
      },
      {
        when: 'a read is listed with approval needed (its argv is off the read-only form and the project’s tier policy holds that command)',
        do: 'POST /api/projects/:id/servers/reads/:name/approval once: the machine’s approvers approve that declaration, and every run after runs at once; until then a run is refused SERVER_READ_NOT_APPROVED naming them, and a changed declaration asks again',
      },
    ],
    practice: [
      'It takes no argument: the argv is the declaration’s, so nothing you send reaches the command.',
      'Each run is a history row naming the read, who ran it, the service, its outcome and exit code; `cut` names what the output limit left out.',
    ],
    example: {},
    redFlag:
      'Handing a person a probe script, or ordering an exec, for what a declared read answers.',
    scenarios: ['a master asked to re-check a production symptom from inside the app'],
    family: 'setup',
    audience: ['master'],
  },
  'POST /api/projects/:id/servers/reads/:name/approval': {
    purpose:
      'Asks the machine’s approvers once to approve a declared read the tier policy holds; once approved, each run of it as written runs at once.',
    situations: [
      {
        when: 'a declared read is listed with approval needed, or its run was refused SERVER_READ_NOT_APPROVED',
        do: 'POST it with an empty body: one exec of it waits for the approvers the answer names, and asking again answers the same one; a read the policy does not hold runs at once and is refused SERVER_READ_NEEDS_NO_APPROVAL',
      },
    ],
    practice: [
      'The approval is of the declaration as written: a changed argv, target or container asks again.',
      'The approved request is the first run; it is on the service history like any run.',
    ],
    example: {},
    redFlag:
      'Asking approval of a read listed with approval `none`: it runs at once; only a read the policy holds waits.',
    scenarios: ['a master’s declared read is the project’s own artisan command'],
    family: 'setup',
    audience: ['master'],
  },
  'POST /api/projects/:id/servers/broker/:app/deploy': {
    purpose:
      'Deploys one app you hold an active app_token grant for, through core: no token, file or port is involved, and no approval waits behind the call.',
    situations: [
      {
        when: 'your app has to be redeployed and an app_token grant on its machine names it and the deploy operation',
        do: 'send { grantId } to the app’s path; core checks the grant, queues the call for the infra agent, which re-checks it and answers; read call.result',
      },
      {
        when: 'you need the app’s recent logs under the same grant',
        do: 'GET projects/<id>/servers/broker/<app>/logs?grantId=<grant>&tail=<1..500>; the answer is call.result, scrubbed and cut to its tail: an ordinary line reads whole, a line that looks like it holds a credential reads as one withheld mark',
      },
      {
        when: 'you hold no grant yet',
        do: 'ask for one: POST projects/<id>/servers/access-grants { server, kind: "app_token", scope: { apps: [<service name>] }, expiresAt }; it is approved at once unless the tier policy holds it, then ask an approver in the room for their word',
      },
    ],
    practice: [
      'A refusal names why before anything runs: AGENT_BROKER_APP_DENIED (an app outside the grant, another project’s or undeclared), AGENT_BROKER_OPERATION_DENIED (deploy not in its operations), AGENT_BROKER_GRANT_REVOKED, AGENT_BROKER_GRANT_EXPIRED or AGENT_BROKER_GRANT_NOT_YOURS.',
      'A refusal also leaves one `broker_denied` history row (no value), never a command. Done with a grant? DELETE projects/<id>/servers/access-grants/<grant> gives back your own, no approval needed.',
      'call.state `approved` or `running` after the wait means the agent has not answered yet: read the machine’s history (GET projects/<id>/servers/commands?server=<machine>, `before` takes a page’s `nextCursor` for older rows) for the row, never call again.',
    ],
    example: { grantId: '00000000-0000-4000-8000-000000000000' },
    redFlag:
      'Reading a handoff file or asking a person with root on the host to deploy for you; the grant is the capability and core relays it.',
    scenarios: ['a deploy asked of a person with root, though the app held a grant: ISS-1847'],
    family: 'setup',
    audience: ['master'],
  },
  'PATCH /api/projects/:id/servers/:server': {
    purpose:
      'Changes a machine; approverIds names the users who alone decide its prod writes and credential grants.',
    situations: [
      {
        when: 'an owner rules who approves writes on one machine',
        do: 'send approverIds with those members’ user uuids; [] leaves the machine with no approver, so none of its approvals can be decided',
      },
    ],
    practice: [
      'Only a project admin writes it, and each change leaves a history row naming who changed it.',
      "A decision by anyone outside the set is refused SERVER_APPROVER_NOT_IN_SET naming who may decide; on a machine with no set every decision, an agent's included, is refused SERVER_NO_APPROVER until an admin names one.",
      'standingFullRights: true is for a one-project machine; a shared one is refused SERVER_STANDING_SHARED. Host root is a root_session grant of at most an hour.',
    ],
    example: { approverIds: ['3f2b8c1e-5d4a-4b7e-9a60-1c2d3e4f5a6b'] },
    redFlag: 'Granting servers.approve to scope one machine; the permission is project-wide.',
    scenarios: ['a master tried to scope one machine’s approvals with a permission grant'],
    family: 'setup',
    audience: ['master'],
  },
} satisfies Record<string, CapabilityCardBody>;

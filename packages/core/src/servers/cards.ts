// The capability cards of the server catalogue doors a project's master calls over REST (ISS-1847),
// beside their routes (`routes.ts`), keyed by the door as the published contract lists it and built
// into the door catalog by `mcp/rest-cards.ts`.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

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
      'Orders a named command on one of the project’s machines; a prod write waits for the approval holder.',
    situations: [
      {
        when: 'a deploy of a docker service names a tag',
        do: 'send params.version as v1.4.2; any other shape is refused SERVER_COMMAND_VERSION_INVALID and nothing is written',
      },
      {
        when: 'a variable has to go, not change',
        do: 'send set_env with params.unset, a list of names; env and unset may come together, a name in both is refused',
      },
    ],
    practice: [
      'Each action takes only its typed fields, no free text; a refusal (SERVER_COMMAND_PARAM_SHAPE) names the kind, action, field and legal shapes. set_env values are typed (number, boolean, enum, URL, path, hostname, image, secret://name); set_command and exec take a listed client and flags.',
      'A name the machine does not hold is refused by the agent AGENT_ENV_NOT_HELD; values are never listed back.',
      'The history row keeps names before and after.',
    ],
    example: {
      server: 'epod',
      action: 'set_env',
      params: { target: 'epod-api', unset: ['OLD_FLAG'] },
    },
    redFlag:
      'Putting a credential, or any value of an unlisted shape, in params; it is refused, and the vault holds the secret (order it as secret://name).',
    scenarios: ['a master put a credential in a server order’s params'],
    family: 'setup',
    audience: ['master'],
  },
  'POST /api/projects/:id/servers/broker/:app/deploy': {
    purpose:
      'Deploys one app you hold an active app_token grant for, through core: no token, file or port is involved, and no approval waits behind the call.',
    situations: [
      {
        when: 'your app has to be redeployed and an approved app_token grant on its machine names it and the deploy operation',
        do: 'send { grantId } to the app’s path; core checks the grant, queues the call for the infra agent, which re-checks it and answers; read call.result',
      },
      {
        when: 'you hold no grant yet',
        do: 'ask for one: POST projects/<id>/servers/access-grants { server, kind: "app_token", scope: { apps: [<service name>] }, expiresAt }; a holder of servers.approve decides it once',
      },
    ],
    practice: [
      'A refusal names why before anything runs: AGENT_BROKER_APP_DENIED (an app outside the grant, another project’s or undeclared), AGENT_BROKER_OPERATION_DENIED (deploy not in its operations), AGENT_BROKER_GRANT_REVOKED, AGENT_BROKER_GRANT_EXPIRED or AGENT_BROKER_GRANT_NOT_YOURS.',
      'call.state `approved` or `running` after the wait means the agent has not answered yet: read the machine’s history (GET projects/<id>/servers/commands?server=<machine>) for the row, never call again.',
    ],
    example: { grantId: '00000000-0000-4000-8000-000000000000' },
    redFlag:
      'Reading a handoff file or asking a person with root on the host to deploy for you; the grant is the capability and core relays it.',
    scenarios: ['a master asked a host administrator to deploy an app it held an app_token grant for'],
    family: 'setup',
    audience: ['master'],
  },
  'GET /api/projects/:id/servers/broker/:app/logs': {
    purpose:
      'Reads the log tail of one app you hold an active app_token grant for, through core, from the app’s own containers.',
    situations: [
      {
        when: 'you need an app’s recent logs and an approved app_token grant names it and the logs operation',
        do: 'GET the app’s path with ?grantId=<grant>&tail=<1..500>; the answer is call.result, scrubbed and cut to its tail',
      },
    ],
    practice: [
      'The same refusals as a deploy, by name, before anything is queued; a log line in no typed shape reads as a withheld mark, as every host output does.',
    ],
    example: { grantId: '00000000-0000-4000-8000-000000000000', tail: 100 },
    redFlag: 'Fetching logs with a Coolify token or by asking for a shell on the host.',
    scenarios: ['a master asked for a host shell to read the logs of an app it held a grant for'],
    family: 'setup',
    audience: ['master'],
  },
  'PATCH /api/projects/:id/servers/:server': {
    purpose:
      'Changes a machine; approverIds names the users who alone decide its prod writes and credential grants.',
    situations: [
      {
        when: 'an owner rules who approves writes on one machine',
        do: 'send approverIds with those members’ user uuids; [] returns the machine to any servers.approve holder',
      },
    ],
    practice: [
      'Only a project admin writes it, and each change leaves a history row naming who changed it.',
      'A decision by anyone outside the set is refused SERVER_APPROVER_NOT_IN_SET.',
      'standingFullRights: true is for a one-project machine; a shared one is refused SERVER_STANDING_SHARED. Host root is a root_session grant of at most an hour.',
    ],
    example: { approverIds: ['3f2b8c1e-5d4a-4b7e-9a60-1c2d3e4f5a6b'] },
    redFlag: 'Granting servers.approve to scope one machine; the permission is project-wide.',
    scenarios: ['a master tried to scope one machine’s approvals with a permission grant'],
    family: 'setup',
    audience: ['master'],
  },
} satisfies Record<string, CapabilityCardBody>;

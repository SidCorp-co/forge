// The capability cards of the project-config doors agents call over REST (ISS-1251): the secret a
// master merges into to finish a testing actor's sign-in, a testing profile, and the project's variables,
// which an agent proposes and a person writes. Each sits beside its route (`secret-routes.ts`,
// `routes.ts`, `variables-routes.ts`), keyed by the door as the published contract lists it and built
// into the door catalog by `mcp/rest-cards.ts`. The project document and gate
// writes are forge_config's (`tool.cards.ts`), so their REST twins carry no second card. Written from
// ISS-1140, ISS-1141 and ISS-1145, where judges could not sign in to an app, and from the calls these
// doors took on forge between 2026-10-17 and 2026-11-16.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const PROJECT_CONFIG_REST_CARDS = {
  'PATCH /api/projects/:id/variables/:variable': {
    purpose:
      'Adds named non-secret keys to a stored named secret’s value without the value leaving core.',
    situations: [
      {
        when: 'judge-login is refused because a testing actor’s secret lacks how the app signs in',
        do: 'patch the keys the refusal names (loginRoute and its kin) into that secret: the master on a test-scope secret, else a project admin',
      },
    ],
    practice: [
      'The secret is addressed by its variable id, the entry GET …/variables lists with its ref.',
      'Only the keys the door names are taken; the password is never retyped or read back.',
      'The project master sets loginRoute, loginBody, tokenPath, signInOrigin and loginAuth (basic: sent as a header) on secret://test/<name> of its own project, a URL route only on an origin an environment declares; any other scope or key is asked of the project admin the refusal names.',
    ],
    example: { set: { loginRoute: '/api/auth/login' } },
    // ISS-1140: judge-login's refusal named a fix no door accepted, so masters asked for the password
    // again to retype the whole secret
    redFlag: 'Asking a person to retype a secret’s whole value to add a sign-in route to it.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a password asked again to add a sign-in route to a secret: ISS-1140'],
  },
  'PUT /api/projects/:id/testing-profiles/:profileId': {
    purpose:
      'Writes a testing profile: the actors and services a judge signs in as, by secret reference.',
    situations: [
      {
        when: 'a judge needs an actor or service it cannot sign in as on an environment',
        do: 'get the profile, add the actor naming its secret:// reference, and write it whole back',
      },
      {
        when: 'the write is refused TIER_ACT_EXCEEDS: the project’s own tier policy holds it',
        do: 'ask a project admin in the room for their word naming the profile, record it at POST …/support/tier-approvals { act: "configure", resource: { kind: "testing-profile", name } }, then write again; never send them to a page',
      },
    ],
    practice: [
      'Its document names references, never values; an actor whose secret is a bare password holds signIn { loginRoute, email, loginAuth? }, else the write is refused TESTING_ACTOR_SECRET_UNUSABLE; the id in the document is the one in the URL.',
      'Write it whole with the baseRevision you read, as a project admin, or as the project’s master where every environment using the profile is of a tier its policy opens for configuring.',
      'An actor whose secret is still owed is declared now, never with a placeholder: the write answers TESTING_SECRET_OWED; the master stores its first value at POST …/variables {"key":"secret://<scope>/<name>",…} where the profile’s tier is open to it, else its secret link asks a person.',
    ],
    example: {
      baseRevision: 3,
      document: {
        $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
        version: 1,
        id: 'dev',
        actors: { member: { role: 'project-member', credential: 'secret://dev/qa' } },
        services: {},
      },
    },
    // forge, 2026-10-17..11-16: 4 of 6 writes refused, among them a document whose id was not the
    // URL's (TESTING_PROFILE_ID_MISMATCH)
    redFlag: 'Writing a password or token into the profile instead of a secret:// reference to it.',
    family: 'setup',
    audience: ['master'],
    scenarios: ['a testing profile written under another id: TESTING_PROFILE_ID_MISMATCH'],
  },
  'POST /api/projects/:id/variables/proposals': {
    purpose: 'Proposes a plain variable change that a holder of env.manage approves.',
    situations: [
      {
        when: 'your work needs a plain variable set or removed and you lack env.manage',
        do: 'propose it on the issue that needs it, with the reason; it takes effect once approved',
      },
      {
        when: 'a person asked you in a room or case for a plain setting, with no issue behind it',
        do: 'propose it with `asked: { kind: message | case, id }` in place of `issue`',
      },
    ],
    practice: [
      'A secret, a file or a credential you need is never proposed (VARIABLE_PROPOSAL_SENSITIVE): a credential holding env.manage, or the project master outside strict, writes it directly at POST …/variables, logged with who and which credential.',
      'The project master writes a plain value directly on every tier, recorded as its act; where the project’s own tier policy holds one (TIER_ACT_EXCEEDS), ask the person in the room for their word naming it and record it at POST …/support/tier-approvals, never a page, or propose it.',
      'A set left without `protected` keeps the variable’s own; no proposal turns protection off (VARIABLE_PROPOSAL_UNPROTECTS).',
    ],
    example: {
      act: 'set',
      environment: 'staging',
      key: 'ORDER_CACHE_TTL',
      secret: false,
      value: '300',
      issue: 'ISS-640',
      reason: 'The reorder fix reads the cache lifetime from the environment.',
    },
    // forge: both proposals in the window were refused, each naming no issue of the project
    // (VARIABLE_PROPOSAL_ISSUE_UNKNOWN)
    redFlag:
      'Proposing a change with neither the issue nor the ask behind it (VARIABLE_PROPOSAL_UNANCHORED), or a secret value in a plain variable; asking a person to approve a value at all.',
    family: 'setup',
    audience: ['master', 'run'],
    scenarios: ['a variable proposal naming no issue: VARIABLE_PROPOSAL_ISSUE_UNKNOWN'],
  },
  'POST /api/projects/:id/variables': {
    purpose:
      'Creates a project variable on an environment, a secret included, as a holder of env.manage or the project master outside strict.',
    situations: [
      {
        when: 'you need to store a secret, a test login say, and are not sure you may',
        do: 'read `writes` on GET …/variables before asking a person for a grant: it names what you may write on each environment and the door, or the grant you lack and who gives it',
      },
      {
        when: 'an environment needs a variable, a secret included',
        do: 'create it with its key, whether it is secret, its environment, value and the issue that needs it',
      },
    ],
    practice: [
      'The right is the approval: a credential holding env.manage, person or agent, writes at once, and each write is logged with who, which credential and when (…/variables/events), never the value.',
      'Outside strict the project master writes a secret on any environment it declares, and a plain value where its tier policy lets an agent configure.',
      '`canManage` answers env.manage alone, never whether you may store a secret: `writes` does.',
    ],
    example: {
      environment: 'staging',
      key: 'TEST_SELLER_PASSWORD',
      secret: true,
      protected: false,
      value: '<the test seller password>',
      issue: 'ISS-4',
    },
    // forge 2026-10-17..11-16: 3 of 5 creates forbidden to agents; galewshot 2026-12-29: ISS-2374
    redFlag:
      'Asking a person for env.manage to store a secret without reading `writes`; an agent without env.manage writing a plain variable past its tier: it is refused VARIABLE_AGENT_PROPOSES and proposes instead (a master the project’s policy holds, TIER_ACT_EXCEEDS: ask the person in the room for their word naming it and record it at POST …/support/tier-approvals, never a page).',
    family: 'setup',
    audience: ['person', 'master'],
    scenarios: [
      'agent credentials creating variables: VARIABLE_AGENT_PROPOSES',
      'a master asking a person for env.manage it did not need to store a test login: ISS-2374',
    ],
  },
  'PUT /api/projects/:id/variables/:variable': {
    purpose: 'Changes a project variable’s value or kind against the version read.',
    situations: [
      {
        when: 'a person changes a variable’s value',
        do: 'send the new value with the baseVersion you read',
      },
    ],
    practice: ['A version moved past is refused VARIABLE_STALE: read it again.'],
    example: { baseVersion: 2, value: '600' },
    // forge: both writes in the window were the steward's, forbidden
    redFlag:
      'An agent without env.manage writing a plain variable directly past its tier: it is refused VARIABLE_AGENT_PROPOSES and proposes instead (a master the project’s policy holds, TIER_ACT_EXCEEDS: ask the person in the room for their word naming it and record it at POST …/support/tier-approvals, never a page).',
    family: 'setup',
    audience: ['person'],
    scenarios: ['the steward writing a variable’s value, forbidden'],
  },
  'DELETE /api/projects/:id/variables/:variable': {
    purpose: 'Removes a project variable.',
    situations: [
      { when: 'a person removes a variable no environment needs', do: 'delete it by its id' },
    ],
    practice: [
      'An agent without env.manage proposes removing a plain variable with act delete; a secret or file it removes only holding env.manage, or as the master outside strict.',
    ],
    example: {},
    // forge: 2 of 3 deletes, the steward's, forbidden
    redFlag:
      'An agent without env.manage writing a plain variable directly past its tier: it is refused VARIABLE_AGENT_PROPOSES and proposes instead (a master the project’s policy holds, TIER_ACT_EXCEEDS: ask the person in the room for their word naming it and record it at POST …/support/tier-approvals, never a page).',
    family: 'setup',
    audience: ['person'],
    scenarios: ['the steward deleting a variable, forbidden: a person decides'],
  },
  'POST /api/projects/:id/variables/:variable/reveal': {
    purpose: 'Shows a secret variable’s value to a holder of env.manage, logged.',
    situations: [
      {
        when: 'you hold env.manage and need a secret variable’s value',
        do: 'reveal it; the read is logged with who, which credential and when, never the value',
      },
    ],
    practice: ['A run reads the values it targets at GET /api/jobs/<run>/variables/<environment>.'],
    example: {},
    // forge: 2 of 3 reveals, the steward's, forbidden
    redFlag:
      'An agent revealing a secret to read it, where its job’s own variables read answers it.',
    family: 'setup',
    audience: ['person'],
    scenarios: ['the steward revealing a secret to read it, forbidden'],
  },
  'POST /api/projects/:id/environments/:environment/variables/sync': {
    purpose:
      'Writes an environment’s variables into its forge-ops compose target’s env file, server-side.',
    situations: [
      {
        when: 'a variable set under Variables & Secrets must reach an app a forge-ops compose target runs',
        do: 'sync that environment; the answer names each key written by fingerprint, never a value',
      },
    ],
    practice: [
      'A protected variable reaches only a production-tier target; each key withheld says why.',
      'A deployment with no forgeOps declared is refused VARIABLE_TARGET_UNBOUND naming what to bind.',
    ],
    example: {},
    // FB-758: epod's production read only its server env file, so a master copied a secret value by
    // hand with forge-ops env, through its own tool call
    redFlag:
      'Copying a variable’s value into a target with forge-ops env set from an agent’s own call.',
    family: 'setup',
    audience: ['master', 'run'],
    scenarios: ['a production value copied by hand into a forge-ops env file: FB-758'],
  },
  'POST /api/projects/:id/environments/:environment/forge-ops/deploy': {
    purpose:
      'Deploys an environment’s forge-ops compose target after writing its variables into the env file.',
    situations: [
      {
        when: 'a release deploys to a forge-ops compose target',
        do: 'deploy through this door with forge-ops’ deploy arguments, so the app starts on the variables Forge holds',
      },
    ],
    practice: [
      'The target is the environment’s declaration; its env file is written before the deploy runs.',
      'A write that fails never deploys: VARIABLE_TARGET_WRITE_FAILED names the key and what was written.',
    ],
    example: { args: { service: 'go-backend', version: 'v1.50.0' } },
    // FB-758: a deploy outside Forge started the app on an env file nobody had written the new value into
    redFlag:
      'Deploying with forge-ops directly after a variable changed, then copying its value by hand.',
    family: 'setup',
    audience: ['master', 'run'],
    scenarios: ['a forge-ops deploy that ran before the variable reached its env file: FB-758'],
  },
  'POST /api/projects/:id/variables/proposals/:proposal/decision': {
    purpose:
      'Approves or rejects an agent’s proposed plain variable change, as a holder of env.manage.',
    situations: [
      {
        when: 'a plain variable change an agent proposed waits on you',
        do: 'approve or reject it, with why where it helps',
      },
    ],
    practice: [
      'A proposal already decided is refused VARIABLE_PROPOSAL_DECIDED.',
      'A sensitive proposal left from before is only rejected (VARIABLE_PROPOSAL_SENSITIVE): write the value directly instead.',
    ],
    example: { decision: 'approve' },
    // forge: both decisions in the window were the steward's, forbidden: a person decides
    redFlag: 'An agent approving its own or another agent’s proposal: the decision is a person’s.',
    family: 'setup',
    audience: ['person'],
    scenarios: ['the steward deciding variable proposals, forbidden: a person decides'],
  },
  'DELETE /api/projects/:id/bindings/:bindingId': {
    purpose: 'Removes a project binding to an integration, against the revision read.',
    situations: [
      {
        when: 'a person ends a project’s use of an integration connection',
        do: 'remove its binding with the baseRevision you read',
      },
    ],
    practice: [
      'It takes project admin; a binding’s target changes through bindings.write instead.',
    ],
    example: { baseRevision: 4 },
    // forge: both removals in the window were an agent credential's, forbidden
    redFlag: 'Removing a binding to rewrite it, where bindings.write changes its target in place.',
    family: 'setup',
    audience: ['person'],
    scenarios: ['an agent credential removing a binding, forbidden'],
  },
} satisfies Record<string, CapabilityCardBody>;

// ISS-2199, ISS-2354: the cards of the doors a master records a person's word through, said in a room it voices.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const MASTER_VOICED_RECORD_REST_CARDS = {
  'POST /api/projects/:id/support/master-release-decisions': {
    purpose:
      'Records a declared decider’s or a linked approver’s go or hold on a release said in a room you voice, citing their message; the release then moves.',
    situations: [
      {
        when: 'a decider the project declares, or a release approver whose chat account is linked to their Forge account, says go, approved or hold on a release in a room you voice, and no room session is there to record it',
        do: 'record it at once: `rid` of the room, `thread` and `message` of their own message, `project`, the whole `version` and `decision` (`approve` or `return`); your reply then reports what the answer says moved',
        watch:
          'a message not a member’s own in that room is refused SUPPORT_RELEASE_DECISION_NOT_HIS_MESSAGE, a speaker neither linked nor declared SUPPORT_DECIDER_NOT_DECLARED with SUPPORT_DECIDER_NOT_LINKED, naming the admin’s link and the owner’s declaration that would admit them, a room you do not voice SUPPORT_RELEASE_DECISION_ROOM_NOT_VOICED; nothing is recorded then',
      },
    ],
    practice: [
      'The record names you as recorder and quotes their message as its source.',
      'A linked approver’s go is decided as their Forge account, named in `approver`.',
    ],
    example: {
      rid: 'GENERAL',
      thread: 'a1b2c3',
      message: 'd4e5f6',
      project: 'forge',
      version: '0.80.0',
      decision: 'approve',
    },
    redFlag:
      'Asking the orchestrator to approve a release on a decider’s go said in a room you voice.',
    family: 'rooms',
    audience: ['master'],
    scenarios: ['a decider’s go said in a room its master voices, recorded by no door: ISS-2199'],
  },
  'POST /api/projects/:id/support/master-rulings': {
    purpose:
      'Records a ruling said in a room you reach as the speaker’s own on the issue, citing their message; a production ruling lets the issue’s run read protected keys.',
    situations: [
      {
        when: 'in a room your project reaches, a project admin says a run may do a production act (use a protected key on production), or the owner says an act on another environment may be done, and no room session is there to record it',
        do: 'record it at once: `rid` of the room, `thread` and `message` of their own message, `project`, `act` (`issue.rule_production` for a production-tier environment, `issue.rule` for any other), `item` the open issue and `ruling` { act in their words, environment }; your reply then says what the answer recorded',
        watch:
          'the room act’s checks hold: a message not theirs SUPPORT_FORGE_ACT_NOT_HIS_MESSAGE, a writer not the grant’s owner SUPPORT_FORGE_ACT_NOT_THE_OWNER, no project.admin (project.write for issue.rule) PERMISSION_FORBIDDEN, production sent as issue.rule SUPPORT_RULING_ENVIRONMENT_IS_PRODUCTION, a message naming neither the act nor its environment SUPPORT_RULING_MESSAGE_NOT_THE_ACT; nothing is recorded',
      },
      {
        when: 'the owner asks in a room for a test account on an environment, production included, and no testing profile holds it yet',
        do: 'declare it as his: `act` `testing_profile.declare`, `item` the profile id, `testing` { environment, actors: { <name>: { role, credential: secret://test/<name> } } }; then store the account as a new test secret or open its secret link',
        watch:
          'his own account needs project.admin; an environment the project does not declare is SUPPORT_FORGE_ACT_SHAPE; never send him to a page to declare it',
      },
    ],
    practice: [
      'The ruling is theirs, written as a person’s; its why and the room’s record name you as recorder. Never ask them again or send them to the issue page.',
    ],
    example: {
      rid: 'GENERAL',
      thread: 'a1b2c3',
      message: 'd4e5f6',
      project: 'forge',
      act: 'issue.rule_production',
      item: 'ISS-75',
      ruling: {
        act: 'Use the mail relay password for the node rollout',
        environment: 'production',
      },
    },
    redFlag:
      'Calling support.owner_forge_act from your own session, or asking an admin again for a ruling they already typed in a room your project reaches.',
    family: 'rooms',
    audience: ['master'],
    scenarios: [
      'an admin’s typed ruling in a room its master voices, recorded by no door: ISS-2354',
    ],
  },
  'POST /api/projects/:id/support/tier-approvals': {
    purpose:
      'Records a person’s word in a room, naming one act on one resource, where the project’s own tier policy holds it for approval; the act then passes for an hour.',
    situations: [
      {
        when: 'an act you made is refused TIER_ACT_EXCEEDS with `approval`, and the person it names says in a room your project reaches to do it',
        do: 'ask them in the room for their word naming the resource; then record it: `rid`, `thread`, `message` of their own message, `act` and `resource` { kind, name } as the refusal named them; then make the same call again',
        watch:
          'a message not in that thread SUPPORT_TIER_APPROVAL_MESSAGE_UNKNOWN, a writer without the role the act needs SUPPORT_TIER_APPROVAL_AUTHOR_LACKS_ROLE, a message not naming the resource SUPPORT_RULING_MESSAGE_NOT_THE_ACT; nothing is recorded',
      },
    ],
    practice: [
      'Never send the person to a page or ask them to approve there: their word in the room is the approval, and your act records it.',
      'A question approves nothing (SUPPORT_TIER_APPROVAL_MESSAGE_IS_A_QUESTION): ask for their plain word naming the resource.',
    ],
    example: {
      rid: 'GENERAL',
      thread: 'a1b2c3',
      message: 'd4e5f6',
      act: 'configure',
      resource: { kind: 'variable', name: 'ORDER_TTL' },
    },
    redFlag:
      'Sending a person to the approvals page, or asking an admin to change the tier policy, for one act they can approve by a word in the room.',
    family: 'rooms',
    audience: ['master', 'run'],
    scenarios: [
      'a production act the project’s policy holds, sent to a page for approval: ISS-2418',
    ],
  },
} satisfies Record<string, CapabilityCardBody>;

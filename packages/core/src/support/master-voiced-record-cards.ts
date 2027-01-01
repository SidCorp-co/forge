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
          'the room act’s checks hold: a message not theirs SUPPORT_FORGE_ACT_NOT_HIS_MESSAGE, a writer not the grant’s owner SUPPORT_FORGE_ACT_NOT_THE_OWNER, no project.admin (project.write for issue.rule) PERMISSION_FORBIDDEN, production sent as issue.rule SUPPORT_RULING_ENVIRONMENT_IS_PRODUCTION; nothing is recorded',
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
} satisfies Record<string, CapabilityCardBody>;

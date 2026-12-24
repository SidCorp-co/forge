// The capability cards of the knowledge doors a master and a run call over REST (ISS-1251), beside
// their routes (`routes.ts`, `org-knowledge-routes.ts`), keyed by the door as the published contract
// lists it and built into the door catalog by `mcp/rest-cards.ts`. Writing a project entry carries the
// orientation's card (`prompt/facts/affordance-cards.ts`). Written from the curation of 2026-11-07,
// the prompt-is-a-map rule and the recall checks recorded on forge's issues.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

const TEACHING_SCENARIO_TEXT = {
  write: 'a room corrected the same way until the text it followed was fixed',
  activate: 'a corrected text written and never activated, so rooms kept reading the old one',
  rollback: 'a new wording confused a room and nothing put the old one back',
} as const;

export const teachingScenarioName = (kind: keyof typeof TEACHING_SCENARIO_TEXT, tier: string) =>
  `${TEACHING_SCENARIO_TEXT[kind]} (${tier})`;

function teachingCards(base: string, tier: string, audience: CapabilityCardBody['audience']) {
  const family = 'knowledge' as const;
  return {
    [`PUT ${base}/teaching/:slug`]: {
      purpose:
        'Writes the corrected text an agent is taught from, as a candidate that changes nothing until it is activated.',
      situations: [
        {
          when: 'a conversation or a review showed the text an agent followed is what led it wrong',
          do: 'send the whole corrected text with the reason naming that conversation, then activate the snapshot it answers',
        },
      ],
      practice: [
        'Refused by name when the text passes the byte budget, names a door that does not exist or leaves a text core reads with none; the active set stays.',
        'A slug a lower tier locked is refused TEACHING_LOCKED: ask for the lock to be lifted there.',
        ...(tier === 'project'
          ? [
              'slug `tier-policy` holds which resource is which tier and what each tier allows: `body` is the policy as JSON, and a boundary core holds or a setting against another is refused by name. `GET projects/<id>/tiers` reads what is in force.',
            ]
          : []),
      ],
      example: {
        title: 'Monitoring',
        body: 'The corrected text.',
        doors: [],
        reason: 'two rooms read the old line as a promise',
      },
      redFlag: 'Fixing one reply when the text that led it wrong is what to change.',
      family,
      audience,
      scenarios: [teachingScenarioName('write', tier)],
    },
    [`POST ${base}/teaching-snapshots/:snapshotId/activate`]: {
      purpose: 'Makes a written candidate the text the next read gets, with no release.',
      situations: [
        {
          when: 'a candidate you wrote is what you mean agents to read from now on',
          do: 'activate its snapshot id; read the refusal when it was built on a set no longer active and write the text again',
        },
      ],
      practice: [
        'Activation is one step: readers see the old set or the new one, never a mix.',
        'A `tier-policy` that opens an act to an agent is a person’s to activate: yours is refused TIER_LOOSENING_NEEDS_PERSON and stays the proposal, so give its snapshot id to an admin who is a person.',
      ],
      example: {},
      redFlag: 'Activating a candidate written long ago without reading what replaced its base.',
      family,
      audience,
      scenarios: [teachingScenarioName('activate', tier)],
    },
    [`POST ${base}/teaching-snapshots/rollback`]: {
      purpose: 'Puts the previous set of taught texts back in one call.',
      situations: [
        {
          when: 'the conversations after an activation went worse',
          do: 'roll back with the reason, then read why before writing the text again',
        },
      ],
      practice: [
        tier === 'platform'
          ? 'Goes back one step only; with no earlier set it is refused TEACHING_NO_PREVIOUS.'
          : 'Goes back one step only; the first set goes back to what the tiers below say.',
      ],
      example: { reason: 'the new wording confused a room' },
      redFlag: 'Rolling back without saying what the new text got wrong.',
      family,
      audience,
      scenarios: [teachingScenarioName('rollback', tier)],
    },
  } as const;
}

export const KNOWLEDGE_REST_CARDS = {
  'POST /api/projects/:id/knowledge/search': {
    purpose: 'Finds the project’s knowledge, lessons and org rulings by topic, ranked.',
    situations: [
      {
        when: 'your task touches an area and you do not know which guide, rule or lesson covers it',
        do: 'search by the concrete nouns of the task, then open the hits you need by slug',
      },
      {
        when: 'you are about to write a knowledge entry or a rule',
        do: 'search for one already holding the subject first, and rewrite that one instead',
      },
      {
        when: 'you want memory hits beside the knowledge hits',
        do: 'send `scope: "all"` for both lists; `scope: "memory"` reads memory alone',
      },
    ],
    practice: [
      'Ask as a short question or topic: it is ranked by its words and its meaning at once.',
      'The hits are the find door’s knowledge filter in its order; no `strategy` is taken.',
    ],
    example: { query: 'when must an agent ask the owner to approve', topK: 5 },
    // forge: 2 of 889 searches rate-limited, both in loops that searched one topic again and again
    redFlag: 'Searching the same topic in a loop instead of opening the hits by slug.',
    family: 'knowledge',
    audience: ['master', 'run'],
    scenarios: ['one topic searched in a loop until rate-limited'],
  },
  'DELETE /api/projects/:id/knowledge/:slug': {
    purpose: 'Removes a project knowledge entry that is wrong, stale or merged into another.',
    situations: [
      {
        when: 'an entry describes code or a direction that no longer holds and cannot be verified',
        do: 'delete it in the change that found it; a wrong entry is worse than none',
      },
      {
        when: 'you merged an entry into its twin (a rule into its `-full` guide, two entries on one subject)',
        do: 'delete the entry you merged away once the one you keep says it all',
      },
    ],
    practice: [
      'Answers `deleted: false` when the slug holds no entry: read it before you take it as removed.',
      'A delete reaches running checkouts only when their orientation is next rewritten.',
    ],
    example: {},
    redFlag: 'Deleting an entry before the one you keep says all it said.',
    family: 'knowledge',
    audience: ['master', 'run'],
    scenarios: ['per-project rules merged into their org guides, the merged entry deleted'],
  },
  'PUT /api/orgs/:orgId/knowledge/:slug': {
    purpose: 'Writes one org-wide ruling or guide that every project of the organisation reads.',
    situations: [
      {
        when: 'a way of working the owner set applies to every project, not one project’s facts',
        do: 'write it as one org entry, never seeded as a rule on each project',
      },
      {
        when: 'the owner changes a direction an org entry already states',
        do: 'rewrite that entry whole under its slug, merging its twin, rather than adding one beside it',
      },
      {
        when: 'your token is fenced to projects (refused PAT_ACCOUNT_ROUTE) or holds no `org.admin`',
        do: 'post the whole entry on the issue for an org admin to save; never write it as a project rule instead',
      },
    ],
    practice: [
      'Needs `org.admin`; an entry missing `source`, `scope` or `recheckWhen` is refused by name.',
      'The write replaces the whole entry: send every field you mean to keep.',
      '`injection: always` puts it in every prompt; keep it to a few short lines, detail on demand.',
    ],
    example: {
      title: 'Settle a configuration’s place before building it',
      body: 'Before building a configuration change, settle where it lives: the project document, a binding or code.',
      injection: 'on_demand',
      source: 'owner ruling 2026-11-12',
      scope: 'every project of the organisation',
      recheckWhen: 'project-config document shape changes',
    },
    // prompt-is-a-map owner rulings 2026-11-01..07: ways of working had been seeded as per-project
    // rules; ISS-1222 c2 is the right path from a fenced master (entry handed to an org admin)
    redFlag:
      'Writing an org-wide way of working as a rule on each project: the copies drift apart and none is the source.',
    family: 'knowledge',
    audience: ['master'],
    scenarios: ['org ways of working seeded as rules on each project: prompt-is-a-map'],
  },
  ...teachingCards('/api/projects/:id', 'project', ['master', 'run']),
  ...teachingCards('/api/orgs/:orgId', 'org', ['master']),
  ...teachingCards('/api/admin', 'platform', ['master']),
} satisfies Record<string, CapabilityCardBody>;

// The capability cards of the release doors a master and a release run call over REST (ISS-1251),
// beside their routes (`routes.ts`, `version-routes.ts`), keyed by the door as the published contract
// lists it and built into the door catalog by `mcp/rest-cards.ts`. Naming a release and deciding its
// approval are the forge_releases door's (`releases.name`, `releases.decide`), so their REST twins
// carry no second card. Written from the release runs, sweeps and hand records on forge's issues.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

const ISSUE = '6f1c2a0e-5b7d-4c1e-9a3f-2d8e4b6c7a10';

export const RELEASE_REST_CARDS = {
  'POST /api/projects/:projectId/releases/:version/roster-judgement': {
    purpose:
      'Judges a shipped release once for its whole roster, at the commit it shipped, in one call.',
    situations: [
      {
        when: 'a release is live and its roster is to be judged',
        do: 'send the commit it shipped, your `run` and one verdict per issue criterion you sampled, once',
        watch: 'a commit that is not the release’s own, or a second call, is refused by name',
      },
      {
        when: 'an issue must stay open for a person’s check',
        do: 'ask an open question on it (POST /api/questions) before the release finishes',
        watch: 'a decision holds nothing',
      },
    ],
    practice: [
      'It comes after the ship: the release has already closed its issues, so a skip finds its issue closed and holds nothing, and a fail reopens it.',
      'One judging run is declared over every issue of the roster; an issue outside its declaration refuses the whole call.',
      'Nothing waits for dev to stop moving: the judgement is on this release’s build, never a later one.',
    ],
    example: {
      commit: 'c82e7d7c3a339c5035efea3bcbb8b6f45c9510ee',
      run: 'f5dc2591-870e-428f-b386-d1c6007bfd9c',
      verdicts: [
        { issue: 'ISS-1', criterion: 1, verdict: 'pass', reason: 'seen on the served build' },
      ],
    },
    redFlag: 'Judging each issue on whatever build dev serves by the time you get to it.',
    family: 'release',
    audience: ['master'],
    scenarios: ['issues held at awaiting_release for dev to stop moving: ISS-1638'],
  },
  'POST /api/projects/:projectId/releases/harm-check': {
    purpose:
      'Reads the change a release ships for harm that cannot be undone: a leaked secret, a movement of money, destroyed data.',
    situations: [
      {
        when: 'before a release ships',
        do: 'send the changed files; a destructive migration answers dryRunRequired, so run it first against a copy',
      },
    ],
    practice: [
      'Only these three block a ship. Auth, permissions and what Babo says are watches after the ship.',
      'A credential-like literal in a test file is graded below a leaked secret: it is named as a test literal, never blocks, and is yours to check by eye. A vendor-format key (private key, AWS, GitHub, Slack, sk-) blocks anywhere.',
      'The answer writes and holds nothing: the run decides.',
    ],
    example: {
      files: [{ path: 'packages/core/drizzle/migrations/0800_x.sql', content: 'DROP TABLE old;' }],
    },
    redFlag: 'Waiting on live traffic to learn what a destructive migration would have done.',
    family: 'release',
    audience: ['master', 'run'],
    scenarios: ['a destructive migration shipped with no dry run against a copy: REQ-122 BC-14'],
  },
  'POST /api/projects/:projectId/release-records': {
    purpose: 'Records a release the agent made outside a release run, under its explicit version.',
    situations: [
      {
        when: 'you released a batch by the project’s own route and it is live',
        do: 'record it naming the version it shipped as, its issues and how it was released',
      },
      {
        when: 'a release run was aborted back to the gate but the release did land',
        do: 'record it here, so its issues close on your record rather than by hand',
      },
      {
        when: 'a criterion was seen failing on production',
        do: 'post it as a fail first (POST /api/issues/:id/verdicts), then record: the release is still recorded, and that issue stays at awaiting_release, named among those not closed',
      },
    ],
    practice: [
      'The version is the one the tag and the running app report; no commit is matched for you.',
      'Any verdict standing on its issues is weighed: a non-commit identity is refused.',
      'It closes every issue it names, one with a criterion nobody judged included (named under notJudged); a decision or the release account holds nothing.',
    ],
    example: {
      issueIds: [ISSUE],
      version: '1.31.1',
      account: 'Deployed 1.31.1 to production from tag v1.31.1; /api/version reports 1.31.1.',
    },
    // ISS-1062 era: client projects closed issues through this door on runtime-identity verdicts the
    // door did not weigh; it now refuses them
    redFlag:
      'Recording a release from the merge alone, before reading that the running app serves it.',
    family: 'release',
    audience: ['master'],
    scenarios: ['issues closed on runtime-identity verdicts through a hand record: ISS-1062'],
  },
  'POST /api/projects/:projectId/release-tags': {
    purpose:
      'Makes the tag vX.Y.Z on a landed commit for a project deployed outside Forge, backfills a shipped Forge release missing one, or verifies the one standing.',
    situations: [
      {
        when: 'a cut is refused RELEASE_DEPLOYED_OUTSIDE and the project’s server door deploys by tag, before you order the deploy',
        do: 'send the version it ships and the whole landed commit it builds; the tag is made, or answered present',
      },
    ],
    practice: [
      'Never push the tag by hand: this is the one route, and the deploy script then finds it.',
      'It writes no release: record the release with release-records once the deploy is live.',
      'A release Forge recorded shipped with no tag (host bound after): its version and recorded commit backfill it.',
    ],
    example: { version: '1.31.1', commit: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' },
    // epod v1.144.0, 2026-12-20: the three other doors made no tag and it was pushed by hand
    redFlag: 'Pushing the release tag to the host by hand because no cut door will make it.',
    family: 'release',
    audience: ['master'],
    scenarios: ['a release tag pushed by hand for a project deployed outside Forge: epod v1.144.0'],
  },
  'POST /api/projects/:projectId/release-batches': {
    purpose:
      'Cuts a release of the issues waiting at awaiting_release, under a version or a fresh one.',
    situations: [
      {
        when: 'a batch landed and its issues wait at awaiting_release with nothing cutting them',
        do: 'cut a release of exactly those issues, giving the version where the project names one',
      },
      {
        when: 'the next cut must not happen yet, and the sweep or a schedule would cut it',
        do: 'hold its draft: POST releases/:version/standing with `decision: "hold"`, `why` and `until` or `condition`; no unattended cut takes it until the hold lifts or its date passes',
        watch: 'a cut by hand still goes through, and its answer names the hold in `heldOver`',
      },
    ],
    practice: [
      'Adding or dropping an issue makes a new release, never a changed one.',
      'The cut dispatches the release job, which carries the run: send no release run of your own.',
      'A release cut by hand names you as its cutter; the sweep’s cut names no person.',
    ],
    example: { issueIds: [ISSUE], version: '0.27.0', name: 'Reorder in one tap' },
    // forge, 2026-10-17..11-16: 4 of 94 cuts refused, for a version taken or behind the line
    // (RELEASE_CUT_VERSION_TAKEN, RELEASE_CUT_VERSION_BEHIND); the sweep cuts what waits on its own
    redFlag:
      'Naming a version by hand that is taken or behind the project’s line, where the next free one would do.',
    family: 'release',
    audience: ['master'],
    scenarios: ['a release version named by hand that was taken: RELEASE_CUT_VERSION_TAKEN'],
  },
  'POST /api/projects/:projectId/release-batches/:runId/abort': {
    purpose: 'Ends a release run that cannot finish, saying why and what it left outside Forge.',
    situations: [
      {
        when: 'a release run stopped and cannot go on (a red cut, a deploy that did not come up)',
        do: 'abort it with a reason and `carried`: each tag, commit or notice left with its version',
      },
      {
        when: 'Forge tells you a run holds its issues at their release step after it stopped',
        do: 'abort with promotedRoster return-to-gate, then record the release if it did land',
      },
    ],
    practice: [
      'carried [] says nothing left; leaving it out leaves the version undecided.',
      'shippedIn takes only a finished, shipped release; a roster deployed under a release whose run ended aborted takes promotedRoster return-to-gate and carried, then POST release-records with issueIds, version, account.',
    ],
    example: {
      reason: 'The deploy did not come up: /api/health 502 for 10 minutes.',
      promotedRoster: 'return-to-gate',
      carried: [{ kind: 'tag', name: 'v0.27.0' }],
    },
    // ISS-670's judge (2026-10-23): an abort sent as {} recorded "aborted by agent" with no reason
    redFlag: 'Aborting with an empty body: the run ends with no reason and its version undecided.',
    family: 'release',
    audience: ['run'],
    scenarios: ['an abort sent as {}: “aborted by agent” with no reason (ISS-670)'],
  },
  'POST /api/projects/:projectId/release-batches/:runId/carried': {
    purpose:
      'Says after the fact what an aborted release left outside Forge with its version on it.',
    situations: [
      {
        when: 'a cut is refused RELEASE_VERSION_UNDECIDED, naming an aborted run of yours',
        do: 'declare what that run left (tags, commits, artifacts, notices), or [] for nothing',
      },
    ],
    practice: ['It only adds; a run still open says it on its own abort instead.'],
    example: { carried: [{ kind: 'tag', name: 'dev-v0.4.0-dev.438' }] },
    // the door refuses a run still open (RELEASE_CARRIED_RUN_OPEN): its own abort says it
    redFlag: 'Declaring what a run left while it is still open, instead of on its own abort.',
    family: 'release',
    audience: ['master'],
    scenarios: ['a cut refused RELEASE_VERSION_UNDECIDED over an aborted run'],
  },
  'POST /api/projects/:projectId/shipped-in-records': {
    purpose: 'Closes an awaiting_release issue on a shipped release that already holds its commit.',
    situations: [
      {
        when: 'an issue shipped by an earlier release, marked merged after that cut so no release claimed it, or a draft holds only such issues',
        do: 'record each shipped in that release (the version the draft’s page names), with evidence the release contains its commit; the draft clears once none is left',
      },
      {
        when: 'an issue’s shipped-in record named the wrong release',
        do: 'send it again with `corrects` naming the version it names now, and a reason',
      },
      {
        when: 'work whose landing names no commit changed no code: a draft holds it, or its approval is held for want of a commit',
        do: 'send `{ issueId, version: null, evidence }`, the evidence saying what you read to know it changed no code. A closed issue leaves every draft and no later one takes it back. One still waiting keeps a person’s wait an ended release named (its abort owed a human), and no automatic or scheduled release cuts it until they act; with no such wait the next automatic release takes it. The answer’s `next` says which',
      },
    ],
    practice: [
      'A release that does not contain the commit is refused, and so is one the host cannot read.',
      '`reason` is sent only together with `corrects`; on a first record it is refused.',
    ],
    example: {
      issueId: ISSUE,
      version: '0.37.0',
      evidence: 'Commit 9c6d6ded is an ancestor of tag v0.37.0 (git merge-base --is-ancestor).',
    },
    // ISS-846: a second record on the same issue was refused RELEASE_SHIPPED_IN_NOT_WAITING until
    // `corrects` existed; masters had recorded late marks by hand for days (ISS-813 to ISS-879)
    redFlag:
      'Cutting a new, empty release for an issue whose commit an older release already shipped.',
    family: 'release',
    audience: ['master'],
    scenarios: ['late merge marks recorded by hand for days: ISS-846'],
  },
  'POST /api/projects/:projectId/release-batches/:runId/approvals': {
    purpose: 'Opens the approval request a production release waits on, with its evidence.',
    situations: [
      {
        when: 'a release run on a project that requires approval waits on you to ask for it',
        do: 'open the request with the commit staged and what you read there; the decision is theirs',
      },
    ],
    practice: [
      'A project that declares no production has no gate to approve: there is nothing to open.',
    ],
    example: {
      evidence: {
        commit: 'c82e7d7c3a339c5035efea3bcbb8b6f45c9510ee',
        environment: 'staging',
        reading: 'Staging serves c82e7d7c3a; every criterion of the roster passes there.',
      },
    },
    // the door refuses evidence whose environment does not fit how the project releases
    // (RELEASE_APPROVAL_EVIDENCE_ENVIRONMENT): a merge-released project's approval names none
    redFlag: 'Opening the request with evidence not read on the environment the approval rests on.',
    family: 'release',
    audience: ['run'],
    scenarios: ['a production release’s approval opened with what was read on its environment'],
  },
  'POST /api/projects/:projectId/release-batches/:runId/method': {
    purpose: 'Says which method a release run works from, before it records anything else.',
    situations: [
      {
        when: 'you start a release run and a deploy or a record is refused RELEASE_NOTHING_RECORDED',
        do: 'record the skill you work from and that you loaded it, then go on',
      },
    ],
    practice: ['Send it first in every release run.'],
    example: { skill: 'forge:release-flow', loaded: true },
    // forge, 2026-10-17..11-16: 449 calls, none refused; a deploy or record before it is refused
    // RELEASE_NOTHING_RECORDED, which is how runs that skipped it learned to send it first
    redFlag:
      'Deploying or recording before announcing the method: the run is refused RELEASE_NOTHING_RECORDED.',
    family: 'release',
    audience: ['run'],
    scenarios: ['a deploy before the method: RELEASE_NOTHING_RECORDED'],
  },
  'POST /api/projects/:projectId/release-batches/:runId/shipped-commit': {
    purpose: 'Names the commit a release run shipped where its merge marks leave it unanswered.',
    situations: [
      {
        when: 'a release run cannot tell which commit it shipped from its issues’ marks',
        do: 'name the commit the running app serves, with evidence',
      },
    ],
    practice: [
      'The commit must hold every landing of the roster; a commit another run holds is refused.',
    ],
    example: {
      commit: 'c82e7d7c3a339c5035efea3bcbb8b6f45c9510ee',
      evidence: '/api/version reports sourceCommit c82e7d7c3a.',
    },
    // forge: its one call was refused; a commit lacking a roster landing or held by another run is
    // refused (RELEASE_SHIPPED_COMMIT_LACKS_LANDING, RELEASE_SHIPPED_COMMIT_HELD)
    redFlag: 'Naming the commit you merged rather than the one the running app reports serving.',
    family: 'release',
    audience: ['run'],
    scenarios: ['the one shipped-commit call, refused for a commit the roster did not hold'],
  },
  'POST /api/projects/:projectId/releases/:version/repair': {
    purpose: 'Repairs a release recorded failed that did ship, keeping the failure on its record.',
    situations: [
      {
        when: 'a release reads failed but it was approved, merged and is served live',
        do: 'repair it to shipped with why and the evidence it is live; it takes project admin',
      },
    ],
    practice: ['Name the failure too as Forge feedback: a repair is evidence, not the fix.'],
    example: {
      outcome: 'shipped',
      reason: 'The run ended failed with no code, but the release is live.',
      evidence: 'MR !5136 merged at b4bbce6f; production serves 0.9.0.',
    },
    // ISS-928 / FB-484: the repair became a routine workaround for runs that ended failed with no code
    redFlag: 'Repairing every failed release by routine instead of reporting why runs end failed.',
    family: 'release',
    audience: ['master'],
    scenarios: ['a failed release repaired by routine instead of reported: ISS-928 (FB-484)'],
  },
  'POST /api/projects/:projectId/releases/:version/standing': {
    purpose:
      'Settles a release’s standing: superseded by a later shipped release, declared live, held on its act, the hold lifted, or a draft member dropped.',
    situations: [
      {
        when: 'a draft’s work is already served by production and the record of it is owed',
        do: 'declare it `live` with what you read: this RECORDS the performed release under the version the draft wears and CLOSES every issue of its roster, it is not an acknowledgement',
      },
      {
        when: 'a reminder asks for an act you are not taking yet',
        do: 'hold it (`decision: "hold"` with `until` or `condition`): acknowledging is its own act and the hold is its door',
      },
    ],
    practice: [
      'The answer names each issue closed and the version it was recorded under (`recorded.closedUnder`), and `recorded.notes` names each roster issue that carries a recorded hold or no criterion, read before the write: read it, no declaration is refused for it.',
      '`carried: [{ issueId, version }]` records an issue an earlier shipped release carried there, never under the draft’s version. `version: null`: no shipped release holds it, so it waits for the next (`recorded.unshipped`), or, closed on a bare mark, leaves every draft (`recorded.settled`).',
      'A draft takes `hold`, `lift`, `live` and `drop` (`issueIds`, `why`: a member that should not be on it leaves every draft, its reason on its record, until it lands again); a dated hold ends early when an issue joins it. A record under the wrong version is moved by POST releases/:version/roster-corrections with `from`.',
    ],
    example: {
      decision: 'live',
      why: 'production serves the release',
      evidence: 'curl -s https://app.example/api/version answers 1.2.0',
    },
    redFlag:
      'Declaring a draft live to clear a reminder: it closes the roster against its recorded holds.',
    family: 'release',
    audience: ['master'],
    scenarios: [
      'a draft declared live to clear a reminder, closing issues that carried a recorded hold (epod ISS-481, 2026-12-24)',
    ],
  },
  'POST /api/projects/:projectId/releases/:version/roster-corrections': {
    purpose:
      'Records issues a shipped release’s head already holds but its roster omitted, as shipped in it.',
    situations: [
      {
        when: 'a release shipped and issues landed at or before its head were left off its roster',
        do: 'record them in one call with why the roster was incomplete and the git evidence the head holds them',
      },
    ],
    practice: [
      'An issue the record refuses is named in `refused`; the rest are settled.',
      'It takes the release act: a project master or admin.',
      'An issue recorded on the wrong release moves: send `from` (the release that lists it now) and each issue goes onto this one, the reason kept in both releases’ history. Write the carrying release first (POST release-records with `issueIds: []`) where it has none.',
    ],
    example: {
      issueIds: ['5f54f447-bfac-4197-b223-9568105d2508'],
      reason: 'The cut named a roster that left this issue out although it landed before the head.',
      evidence: 'git merge-base --is-ancestor <merge commit> <release head> exits 0.',
    },
    redFlag: 'Correcting a roster with no git evidence that the release head holds the issue.',
    family: 'release',
    audience: ['master'],
    scenarios: [
      'an issue the release head held, left off its roster and recorded with no evidence',
    ],
  },
  'POST /api/projects/:projectId/releases/:version/note-corrections': {
    purpose:
      'Corrects what a shipped release says of one issue it carries, keeping who, why and the old note.',
    situations: [
      {
        when: 'a shipped release’s note of a change is wrong or misleading',
        do: 'send the issue, the whole corrected note and why, as a project admin',
        watch:
          'a release not shipped, or one not carrying the issue, is refused by name; before the ship, edit the note on the issue',
      },
    ],
    practice: ['The note is replaced whole: send every field it should keep.'],
    example: {
      issueId: ISSUE,
      releaseNotes: {
        section: 'Fixed',
        title: 'Orders name their store',
        userFacing: 'Orders list the store that sold them.',
      },
      reason: 'The note named the wrong change.',
    },
    redFlag: 'Editing a shipped note on the issue, which records no reason.',
    family: 'release',
    audience: ['master'],
    scenarios: ['a shipped release’s note was wrong and could not be corrected: ISS-2093 c7'],
  },
  'POST /api/projects/:projectId/release-batches/:runId/finish': {
    purpose: 'Records that a release run released its roster, naming the commit production serves.',
    situations: [
      {
        when: 'your release run deployed and you watched production serve the release commit',
        do: 'finish naming that commit, then read release-batches/<runId>/state until finished or failed',
      },
      {
        when: 'a production site was deployed outside Forge in this release',
        do: 'name every production site in `sites` with what it serves, or the release holds as not shipped',
      },
      {
        when: 'you have an account of the release to give: the tag, what you read, what you did',
        do: 'send it as `note` on this finish; the release page shows it, and a comment on each roster issue is not where it goes',
      },
    ],
    practice: [
      'It answers accepted at once; the outcome is finish.state on the run’s state read.',
      'A second finish naming another commit while one runs is refused RELEASE_FINISH_IN_FLIGHT.',
      'On an ended run it records only what the record lacks, else it is refused RELEASE_FINISH_STANDS naming the finish that stands.',
    ],
    example: { commit: 'c82e7d7c3a339c5035efea3bcbb8b6f45c9510ee' },
    // forge, 2026-10-17..11-16: 129 of 548 finishes refused, most while the batch still waited on
    // its approval (RELEASE_AWAITING_APPROVAL) or named no site (RELEASE_SITE_UNDECLARED); the
    // release run's prompt says never to finish because the steps ran without throwing
    redFlag:
      'Finishing because the steps ran without throwing, before the approval is decided or the deploy is seen live.',
    family: 'release',
    audience: ['run'],
    scenarios: ['a release finished while its approval still waited: RELEASE_AWAITING_APPROVAL'],
  },
  'POST /api/projects/:projectId/release-batches/:runId/range': {
    purpose: 'Reports what a release’s commit range ships, from the checkout that cut it.',
    situations: [
      {
        when: 'you pushed the release commit and have not deployed it yet',
        do: 'run `forge-runner release range --project-id <id> --run <runId> --head <sha>` in that checkout',
      },
      {
        when: 'it is refused RELEASE_RANGE_OUTSIDE_ROSTER',
        do: 'do not deploy: cut from a head holding only the roster’s landings and report again, or abort',
      },
    ],
    practice: [
      'Send it through the CLI verb, which reads git; a base this checkout lacks is fetched and sent again.',
      'Forge tags the head you report v<version> once, so the build you deploy reads its version.',
    ],
    example: {
      base: '9c6d6ded0b1e4f2a8a7c5d3e1f0b2a4c6d8e0f1a',
      head: 'c82e7d7c3a339c5035efea3bcbb8b6f45c9510ee',
      changes: [{ path: 'packages/core/drizzle/migrations/0672_x.sql', change: 'added' }],
      files: [{ path: 'packages/core/drizzle/migrations/0672_x.sql', base: null, head: 'ALTER …' }],
    },
    // forge, 2026-10-17..11-16: 14 of 431 reports refused (RELEASE_RANGE_BASE_MOVED and
    // RELEASE_RANGE_OUTSIDE_ROSTER are the ones the release prompt names)
    redFlag:
      'Deploying a head the range refused as outside the roster: it ships issues still waiting at the gate.',
    family: 'release',
    audience: ['run'],
    scenarios: ['a release head outside the roster: RELEASE_RANGE_OUTSIDE_ROSTER'],
  },
  'POST /api/projects/:projectId/release-batches/:runId/range/reads': {
    purpose:
      'Answers which of a release range’s changed files Forge reads, before their text is sent.',
    situations: [
      {
        when: 'you report a release’s range and need to know whose text to send',
        do: 'let `forge-runner release range` ask it; send only the files it names in the report',
      },
    ],
    practice: ['The CLI verb asks it for you; call it by hand only when the verb cannot run.'],
    example: {
      changes: [{ path: 'packages/core/contracts/forge-api.openapi.json', change: 'changed' }],
    },
    // forge, 2026-10-17..11-16: 432 asks, none refused, each from the release range verb
    redFlag:
      'Sending every changed file’s text in the range report instead of only the files this read names.',
    family: 'release',
    audience: ['run'],
    scenarios: ['the range report’s file texts asked by the release range verb'],
  },
  'POST /api/projects/:projectId/release-batches/range/dry-run': {
    purpose:
      'Dry-runs a release range’s migration reading on a list of changed paths, and records nothing.',
    situations: [
      {
        when: 'a judge on a served build must show a Prisma migration listed, or a migration-like path named as unrecognised',
        do: 'send `changes` naming the paths and read `migrations` and `unrecognisedMigrations`; it writes no range, tag or row',
      },
    ],
    practice: [
      'This is the dry-run route a judge calls for a range; `POST release-batches/:runId/range` records one and tags its head.',
      'Send paths alone: a drizzle migration is read from its journal’s text, which a dry run is not sent.',
    ],
    example: {
      changes: [
        { path: 'prisma/migrations/20261204101500_add_sites/migration.sql', change: 'added' },
        { path: 'db/migrations/001_init.sql', change: 'added' },
      ],
    },
    redFlag:
      'Recording a range, or tagging a head, only to see how a made-up changed-file list reads.',
    family: 'release',
    audience: ['run'],
    scenarios: ['a judge dry-runs a range’s migration reading without recording one'],
  },
} satisfies Record<string, CapabilityCardBody>;

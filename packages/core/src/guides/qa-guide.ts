// The judging method of the capability-guide registry: how a run sent to judge one issue somebody
// else built reads what it is held to, judges it on the running build and writes each verdict —
// over core's REST door alone. Same shape, same consumers as registry.ts.
//
// Altitude (NT1): the order of the reads and what a verdict counts for. The verdict body itself is
// the `issue-flow` guide's (section 5); this page points at it rather than restating it.

import { guideRef } from './guide-ref.js';
import { MACHINE_HOLD_RULE } from './machine-hold-rule.js';
import { MARK_A_BOX_SHOT, SCREEN_REPORT_RULE } from './screen-report-rule.js';
import type { CoreGuide } from './types.js';

export const QA_GUIDE: CoreGuide = {
  slug: 'qa',
  audience: 'agent',
  title: "Judging an issue's criteria on the running build",
  index: {
    gives: 'judging an issue someone else built',
    when: 'you judge criteria on a running build',
  },
  summary:
    'The method of a run sent to judge an issue somebody else built: the REST reads for what its verdicts are held to, where to start, the verdict history, how a criterion is exercised and recorded, and which design revision a design issue is judged on.',
  version: 5,
  body: `## Judging an issue's criteria on the running build

This is the method of a run sent to judge one issue somebody else built. It builds nothing, lands
nothing and moves no status. Every act below is a REST call; on a runner box \`forge-runner api <path>\`
makes it with the pane's credential.

${MACHINE_HOLD_RULE}

### Four rules
1. **Judge what is running, not what was written.** Use the thing answering at the build you were
   sent to; read the code afterwards only to give a finding its location.
2. **Each verdict goes up the moment it is judged.** The verdicts are the one part of a judging run
   that outlives it. A set held back for one write at the end is lost with the run.
3. **You do not edit the criteria you judge, and you do not fix what you find.** Say what you saw;
   a criterion whose wording is wrong is said so in your verdict's reason, and corrected by whoever
   owns the issue (\`PATCH /api/issues/:id/criteria/:n\`, which keeps its verdicts).
4. **Only a demonstrated harm blocks.** The task cannot be done, its result is materially wrong, work
   is lost, or the way round it is one nobody would find. Anything else is a note, not a fail.
   A criterion that no longer holds because a later landed issue changed it on purpose is no
   regression: record it \`skipped\`, naming that issue and its criterion, never \`fail\`; the
   master supersedes it (a skip alone never lets the issue close: a close wants a \`pass\` on every live
   criterion).

### What your verdicts are held to
Read these before judging anything, while whoever sent you can still equip you.
- A verdict the run that built the change wrote is that builder's evidence and counts as no
  judgement, whatever \`qa\` (\`GET /api/projects/:id/policy\`) says: yours is the one that counts.
  A verdict refused \`VERDICT_BY_BUILDER\` (nothing written) was read as the builder's: where the
  building run is still live on your box, send \`run\` with your box's run id. A run declared over an
  issue before its merge was recorded, at a status short of \`awaiting_release\`, is read as its
  builder, and the answer names that status: record the merge, move the issue on, and declare a new
  judge run. A run core has not
  admitted yet, its declaration still queued, writes no verdict: one naming it is refused
  \`VERDICT_SESSION_NOT_ADMITTED\` with the refusal it waits behind, and nothing is written.
- \`GET /api/projects/:id/issues?status=awaiting_release\` lists the issues whose work landed and waits
  on its release. Their criteria are judged on the build the release ships.
- \`GET /api/issues/:id/criteria\` lists each live criterion: its statement, its \`class\`
  (\`observable\` is judged on the running build, \`server_side\` on it from inside the running server,
  \`code_property\` by the review against the diff),
  the \`judge\` it routes to, its kept \`probe\`, its \`latest\` verdict with the identity that
  verdict was taken at, and its \`weighing\`: whether the gate that will decide the issue counts it
  (\`earned\`), its \`standing\`, the \`reason\`, and \`weighedOn\` — at the landing where a promotion
  stands before production, else at what is served (the \`environment\` judged on until release).
- \`GET /api/issues/:id/design\` gives the proof the design names for each criterion.
- \`GET /api/issues/:id/review\` lists what the review owes: the code-property criteria are its, not
  yours. A run declared \`--role reviewer\` judges them, a closed issue's too; ask for one rather than
  sending the review's judgement yourself (\`judge: "review"\` at \`POST /api/issues/:id/verdicts\`, or a
  \`judge: review\` line in a verdict fence), which a \`qa\` run is refused (\`VERDICT_JUDGE_NOT_RUN_ROLE\`).
- \`GET /api/issues/:id/judged-build\` answers the build a verdict on the issue defaults to: the sha the
  environment serves, and in \`basis\` whether it holds the issue's landed commit. Where the project
  names its testing environment (\`delivery.judgedOn\`), that is the build that environment serves
  (\`source: judged-on\`), judged there as a \`runtime\` verdict at that commit.
  Where the environment serves a later build than the one it names (a deploy after the release),
  \`served\` names that build and whether it carries the issue's change unchanged. \`unchanged\`: it
  descends and its added commits touch none of the issue's files, so judge what it serves and record a
  \`commit\` verdict at \`sha\`, naming the served build and that ancestry in the reason. \`touched\`,
  \`not-descendant\` or \`unread\`: what runs is not the build named, so judge nothing and report
  \`served.why\`.
- \`GET /api/projects/:id/config\` answers the project document: each environment's address and the
  testing profile its testers get in through, whose \`limits\` say what that environment does not have.
- \`GET /api/projects/:id/masters/owed\` is where a judge reads what a master owes: the line the
  project's master would be shown now (\`work.owedLine\`), an owner's message a bound room left
  without a turn included, composed as its box's verdict composes it. It writes nothing.
- To act as an actor of the testing profile, run \`forge-runner judge-login <profile> <actor> --run <run>\`
  on the box: it reads that actor's secret and signs in itself at the deployment you judge, and
  writes only a session, a header file for \`curl -H @<file>\` and a Playwright storage state, whose
  paths it prints. You never hold the password: never open, print or measure either file, and the
  run's close removes them. A secret it cannot sign in with, or a sign-in refused, is refused by name
  and nothing is written: report it, never read the value instead. A \`403\` naming \`UNTRUSTED_ORIGIN\`
  (or any origin) is not \`judge-login\` unable to send an Origin: it sends the actor secret's
  \`signInOrigin\` as the login's Origin, so the secret, not the command, lacks it or holds the wrong
  one. Report that the actor's sign-in secret needs \`signInOrigin\`: \`https://<host>[:<port>]\`, the origin
  a browser signs in from. It reads
  \`GET /api/jobs/<run>/testing-profiles/<profile>/secrets?actor=<actor>\`, the one secret behind that
  actor (\`service=<service>\` for a service, \`ref=<ref>\` for one reference), which answers the value
  itself. Name the one actor the criterion needs: a read naming none is refused
  \`TESTING_SECRET_UNCHOSEN\` with the profile's actor and service names, and no read answers the
  whole profile. A job sends \`self\`. A run a master declared reads under
  its box's credential with \`forge-runner api 'jobs/self/testing-profiles/<profile>/secrets?actor=<actor>'\` from
  inside its own checkout, where the box sends the id of the run declared over that checkout in place
  of \`self\` and says so on stderr; from anywhere else it sends that run id as \`<run>\` itself. Core learns of a declared run when its box opens the run's session there:
  before \`forge-runner run declare\` answers, or on the next sweep of a box on forge-runner 0.18.0 or earlier, seconds after: a read before it is refused
  \`TESTING_SECRETS_RUN_NOT_RECORDED\`, and the same call answers once it has. Only the profile of the environment the issue's
  work is on is answered, while the run runs: production where a shipped release carried it, else the one
  deploying the branch its merge mark targets; for an issue with nothing landed (an investigation), the
  environment the run names with \`--environment <env>\` (\`&environment=<env>\`), else
  \`delivery.judgedOn\`, else production. A refusal names the environment and what named it. Each read is audited on the issue and each
  value is scrubbed from what the run posts. A judge declared at a requirement
  (\`--requirement REQ-n\`) reads the environment its delivering issues landed on, else the one
  \`delivery.judgedOn\` names, else production, each read audited on the requirement; where none of
  those names one it is refused \`TESTING_SECRETS_NO_JUDGED_ENVIRONMENT\`, saying what to declare
  instead. Keep a value in no file, comment or commit.
- A session working for a person on a box, with no master to declare for it, gets a run from that
  person: someone holding project admin calls \`POST /api/projects/:id/review-runs\` with
  \`{ issue, box, profile, minutes? }\`, and the session reads that one profile under the box's
  credential (\`FORGE_BORROW_FROM=<runner config dir>/forge-runner/master/<slug>/forge-cli.json
  forge-runner api 'jobs/<runId>/testing-profiles/<profile>/secrets?actor=<actor>'\`) until the run is closed at
  \`devices/me/run-sessions/<sessionId>/close\` or reaches its end (30 minutes unless named, 120 at most).

A criterion you have no route to is a \`skipped\` naming what is missing. A criterion that needs a report-scope intake key (a client app's \`POST …/feedback/report\`) and you hold none: ask \`POST /api/projects/<id>/capabilities/check { want: "a report intake key" }\` first; its \`missingGrants\` carries the grant, the door that grants it and a \`skipReason\` to record as the \`why\`, so the skip names the missing grant and never reads as a silent one. Where every criterion you
were given would be one, say so and stop: a credential or a person is what was owed, not a run.
A skip is not a pass and no close passes over it: a criterion that truly cannot be judged live leaves by the holder's \`unmet\` placement at the close (the next batch's issue, a new issue, or the requirement), never by a skip. A skip does not unearn a criterion either: where it stands on a pass at the same
build, or on one its landing earned, the skip is refused \`VERDICT_SKIP_OVER_PASS\`, and the pass stands. At a shipped release's
build, an identity that release never counts is refused \`VERDICT_IDENTITY_NOT_COUNTED\`, naming the
one it counts: the commit, or a runtime where the project names \`delivery.judgedOn\`.

### Where to start
Read \`latest\` on each criterion. Judge the ones carrying no verdict, a \`skipped\`, or a verdict taken
at an identity other than the build you were sent to judge. A verdict already taken at that build
is a verdict, not a draft: judge it again only where it cites something other than what you were sent
to judge. A verdict recorded before the issue's latest reopen is evidence about an earlier build and
counts for nothing now.

### The verdict history
\`GET /api/issues/:id/events?kind=verdict\` lists every verdict ever written on the issue, each as a
record carrying its criterion, verdict, identity, reason (\`why\`), evidence, judge and probe, with
when it was written. The criteria read keeps only the latest per live criterion; its \`retired\` list
holds each criterion the plan reworded or removed, with every verdict it carried.

### Exercising a criterion
Work it the way the person in it would, the states they reach by accident included: the empty list,
the lapsed session, the field left blank, the second submit. A criterion exercised only down the path
that works has not been tested. Plant the failure the criterion guards against where you can, and
watch the probe go red before its green counts. A verdict is worth what its reader can re-run: the
steps, what you expected, what you observed. Captures go outside the checkout you are judging.

A criterion a person sees is exercised in a Forge Box (${guideRef('boxes')}): open one for the
issue and criterion, walk it as the person would with \`forge-runner box act\` (snapshot to find,
act, then screenshot and look), and mark the criterion's span, so the owner can watch you and the
clip attaches itself.

A screen is judged at the widths people use it at, not only the one its criterion names: a narrow
width and the desktop widths 1280x800 and 1440x900, with each side panel the screen has both open
and folded. A layout that breaks at any of them (a column squeezed to nothing, a control cut off or
past the window's edge, a toolbar wrapping over what it serves) fails the verdict with a capture at
that width, whatever width the criterion was written for. ${SCREEN_REPORT_RULE} ${MARK_A_BOX_SHOT}

A criterion drawn from a design a person gave is judged element by element against the deployed
build (a mockup page, a kit, a list of fields): each element is named in the verdict's reason, and one
that is missing fails it, whatever else the screen holds.

### Writing each verdict
\`POST /api/issues/:id/verdicts\` per criterion, as ${guideRef('issue-flow')} (section 5) gives the
body: the identity the build serves, written whole, the evidence uploaded first and cited by its file
name, its attachment id or its \`/api/attachments/:id/download\` URL (relative or whole), each held
by this issue or answered \`unresolved\` in the write's reply, the
probe an observable criterion keeps, and its clip or \`withoutClip\`. A server-side criterion cites the
capture of what you ran inside the running server instead, and keeps no probe and no clip
(\`VERDICT_CAPTURE_REQUIRED\`, \`VERDICT_PROBE_SERVER_SIDE\`). A code-property criterion is the
review's, and a verdict recorded on it as QA's is refused (\`VERDICT_JUDGED_BY_REVIEW\`). On a project that declares no production
environment nothing runs that Forge observes: the build is the commit \`judged-build\` names, its
identity is \`{ kind: 'commit', sha }\` at that commit, and a \`runtime\` identity there is refused
\`VERDICT_RUNTIME_UNOBSERVED\`.
On a project whose production declares no source probe, its releases are its agent's record by
version and no commit is matched: name the release the app reported,
\`identity: { kind: 'release', version: '0.76.0' }\`, one the project recorded as shipped. It counts on
the issue and for its requirement while that release, or a later one at no lower a version, is the
newest the record holds. Refused by name: \`VERDICT_RELEASE_SHAPE\` (no release version),
\`VERDICT_RELEASE_UNUSED\` (production reads its commit, or there is none) and
\`VERDICT_RELEASE_UNKNOWN\` (no release recorded as shipped under it).
A criterion the owner's \`decision\` record accepts as proven by a test run at a named commit is
recorded as that commit pass with \`acceptedOn: <the decision's event id>\`: the release reads it
accepted, never proven, and no judging run is owed on it. Refused by name, nothing written:
\`VERDICT_ACCEPTANCE_NOT_DECISION\`, \`VERDICT_ACCEPTANCE_NOT_PASS\`, \`VERDICT_ACCEPTANCE_NOT_COMMIT\`.

### Marking the release visual
A screen change is shown on its release page by what you mark, and by nothing else. On the pass whose
capture shows the change best, send \`releaseVisual: { desktop, phone, still, seconds }\`: the desktop
clip or shot (1440x900), the phone shot (390x844), the still the clip opens on and the clip's length,
each an attachment of this issue by its id or download URL, never its name. A line whose landing
touched \`ui\` with no mark reads "visual owed" until you mark one or say why in \`withoutClip\`.
Refused by name: \`VERDICT_RELEASE_VISUAL_FOREIGN\`, \`VERDICT_RELEASE_VISUAL_SHAPE\`.

### An outside call
A criterion whose change calls an outside provider says how that call was proven:
\`integrationProof: "live"\` against the provider or its test account, \`"simulated"\` against a
mock. Its release page line reads Live or Simulated, and a Simulated line is not ready for
production approval.

### A design issue
A criterion judged against a design is written with
\`identity: { kind: 'design', workflow, revision }\`, \`workflow\` being the design's flow name or
uuid. It is judged against the newest approved revision of that design:
\`GET /api/projects/:id/workflows/:workflow/design\` names it as \`approvedRevision\`, and a later
revision standing proposed (\`proposedRevision\`), under this issue or another, is not it. Content that holds only on an unapproved
revision does not satisfy the criterion: the verdict taken at the newest approved revision is a
\`fail\` whose reason names the revision holding the content and that it waits on its approver. A
verdict naming the unapproved revision is refused \`VERDICT_DESIGN_UNAPPROVED\`. Where no revision of
the design was ever approved there is nothing to judge against: the verdict is \`skipped\`, naming
the revision that waits.

### When you are done
Report one line per criterion: its verdict, the build or revision it was taken at, and what it was
taken from. A \`fail\` you record sends an issue past its build back to \`reopen\` by itself, and the
correction is made there: file no new issue for it. You move no status yourself.`,
};

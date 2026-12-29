# The merged mark: what the two columns mean

`packages/core/src/issues/merge-record.ts` is the only writer of
`issues.merged_at`, `issues.merged_commit_sha`, `issues.merged_landing` and `issues.merged_artifacts` —
`scripts/check-merged-at-writers.mjs` holds that — and `mergeMarkKindOf`, in the same file, is the
only reading of what the columns MEAN.

| `merged_at` | `merged_commit_sha` | `merged_landing` | kind |
|---|---|---|---|
| empty | — | — | `unmarked` |
| set | empty | empty | `asserted` |
| set | empty | text | `landed` |
| set | a sha | — | `observed` |

`landed` (ISS-1327) is a mark that names where work landed — a live URL, a docs store, a CMS entry,
a published storefront resource — on any shape since ISS-1017. Like `asserted` it is somebody's word, not a merge Forge
witnessed; unlike `asserted` it names the thing that landed. The table's
`issues_merged_landing_chk` refuses a landing with no `merged_at`, blank, or past 2000 characters.

`asserted` is not a half-written row. It is ISS-959's encoding for a merge nobody here
observed: somebody's claim that work shipped. `observed` is a merge Forge holds its own
record of — a pull request it saw merged, or a commit it read from the project's repository
itself (below). The two are as different as a receipt is from a promise, and until ISS-1126
the distinction lived only in the columns — every surface that wanted it had to re-derive
it from a null test, and none of them did. Measured on forge-dev, 2026-09-20: 851 of 851 marks
were asserted and nothing an agent read said so.

A second place deciding what the pair means would be the single-writer defect one axis
over: a reader that disagrees with the writer about which state it is looking at is how
state starts lying.

## An empty string is not a commit

The column is plain text with no check constraint, so `''` is representable. `observed`
is a claim that Forge holds a record of the merge; a column holding nothing is not that
record, whichever of `null` and `''` it holds. `merged_at` decides first: a sha with no
timestamp is `unmarked`.

## What `POST /api/issues/:id/merge` writes, on each path

`applyMergeMarker` looks for a merged pull request Forge has projected whose commit is this issue's
landing (`packages/core/src/issues/merge-identity.ts:identifiedMergeForIssue`, below). Where it
finds one it stamps `merged_at` AND `merged_commit_sha`, from that record. Where it finds none it
stamps `merged_at` alone.

Every mark on the `git` shape that carries `commit` reads it from the project's repository through
its binding (`readCommitLanding`, `packages/core/src/issues/commit-landing.ts`), whoever marks it and
whatever work evidence the issue holds. Before 2026-10-30 only an agent's mark on an issue with no
other work evidence was read (ISS-1318), so a run's mark on an issue carrying its branch (ISS-562 at
61043f926) and a person's mark at a request's merge (ISS-783 at #1235's e54c95e12) read as claims
while the same shape without evidence read observed (ISS-781). The commit counts where the
repository resolves it, it is this issue's by the rule every merge stamp is judged by
(`packages/core/src/issues/merge-identity.ts:mergeIdentityOf`: its subject declares the issue by
`declaredIssueSeqs`, it merged a change request that links the issue — read from the projection's
links, so a mark made before the host's report of the merge arrives still counts — or it is the
merge of an owed filing the issue answers), and the base branch or the release chain's live branch
contains it. Then `merged_at` and `merged_commit_sha` are stamped with the full sha the repository
resolved and its committer date, and the mark reads `observed`. A subject declares each key it
names, and a key carries the bare numbers `/` joins to it: `merge: ISS-46/47/48 — …` is the landing
of all three (`packages/core/src/projects/commit-owners.ts:declaredIssueSeqs`; ISS-1445, where it
was read as ISS-46's alone).

Such a commit amends in place a mark that stands asserted, at any status, closed included, with no
reopen (`packages/core/src/issues/merge-record.ts:recordIssueMerge`, `amendsAsserted`; ISS-1445,
sidpeak 0.32.0: its release run marked each issue at the run's shared commit, and the beta mirror
refused the rows for an empty `merged_commit_sha`). Such a commit fills `merged_commit_sha` and `merged_target`,
keeps the asserted mark's `merged_at`, so neither the status nor the order against a release moves,
and drops the paths a box read at another commit, which the paths it names replace. Both trail records
stand, and the answer and the mark's comment say what it wrote over
(`packages/core/src/issues/landing-evidence.ts:amendedAssertedSentence`). Where a dev issue's asserted mark still holds no commit, the beta port sends the commit of the dev release record that shipped the issue and says so on beta's mark; with neither it refuses `BETA_PORT_NO_MERGED_COMMIT` (`packages/core/src/beta-port/markers.ts:landingMark`; ISS-1471). A design approval's stamp is
not such a mark: code marked over it is read as above and takes its own time. On an issue that is not closed, a
commit named over a merge observed at another commit is a later landing when it descends from that
commit: the mark moves forward to it, the earlier commit kept on the issue's history as
`issue.mergeForwarded` (`packages/core/src/issues/mark-forward.ts:forwardMark`; ISS-2178, a multi-batch
issue's later landing stayed a claim). One that does not descend is refused `MARK_NOT_DESCENDANT`, one
whose descent nobody could read `MARK_DESCENT_UNREAD`, and an earlier commit the mark descends from is
no new landing. On a closed issue an observed mark is never written over: a commit the repository
vouches for is refused `MARK_ALREADY_STANDS` (`standingObservedRefusal`), naming the correction door
below; a later mark the repository does not vouch for changes nothing either way.

Where the repository does not vouch for it, the mark is recorded all the same, whoever marks: the
commit is the caller's claim (`packages/core/src/issues/mark-trail.ts:currentMarkClaims`), which a
release places, and what the repository answered is the mark's **reading**
(`packages/core/src/issues/commit-landing.ts:commitReadingOf`): `found`, `not_found`
(`COMMIT_NOT_IN_REPOSITORY`), `not_on_target` (`COMMIT_NOT_LANDED`), `not_this_issue`
(`COMMIT_NOT_THIS_ISSUE`) or `unread` (`COMMIT_UNVERIFIED`, the repository could not be read), each
with the words the read gave. A reading refuses nothing (owner, 2026-11-05, ISS-1017: whether work is
done is the agent's call). Before that an agent's mark on an issue with no other work evidence was
refused on every such answer, and a mark naming no commit, branch or handoff `NO_WORK_EVIDENCE` (epod
ISS-74, a docs-store deliverable with no commit, could not be marked at all). A commit named only in
`note` is no claim.

A `not_found` reading is the source host answering that the commit resolves to no object in the
repository; `unread` says nothing about the commit. The mark stands either way, and a `not_found`
answer names the route for code that lands in another project's repository — land this project's
half, at least its changelog fragment, and mark at that commit
(`packages/core/src/issues/mark-said.ts:NOT_HELD_ROUTE`, ISS-1340, FB-750). No release of this
project can ship such a commit, so while it is the issue's only landing (no observed commit, no
landing named) the release sweep drafts no release for it and holds it `RELEASE_LANDING_NOT_HELD`
naming that route (`packages/core/src/issues/landing-not-held.ts:landingsNotHeldOf`,
`packages/core/src/release-batch/release-sweep.ts`). The sweep reads the reading the mark recorded
and asks no source host.

Where no host or repository resolved the mark's `commit`, so the mark records it as the caller's
claim, it is the whole 40-character sha or the mark is refused `COMMIT_NOT_WHOLE`
(`packages/core/src/issues/landing-evidence.ts:wholeCommitRefusal`) and nothing is written: the claim is read only as the
whole sha (`packages/core/src/issues/mark-trail.ts:CLAIMABLE_COMMIT`), so an abbreviation stamped would be a mark the release
never places (ISS-575). A commit a host or the repository resolved is stamped as the whole sha it
read.

Where the caller names a `landing` and no merged pull request exists, it stamps `merged_at` AND
`merged_landing`, on any shape. On every path but the one above, the caller's `commit` never reaches
the column — it reaches the audit trail as the caller's claim.

## What a mark records of what it was told

No mark is refused for the evidence it lacks — no commit, branch, handoff, `target`, or landing of
the project's shape (ISS-1017). Whatever the call names is recorded as named on the mark's trail
record (`issue.mergeMarked`, `packages/core/src/issues/mark-said.ts:saidOf`): `commit`, `target`,
`landing`, `artifacts`, the count and commit of `changedPaths`, a `liveReading` (`{ url, status }`, the
address the agent read the work live at and what it answered; core never fetches it), `note`,
`mergedAt`, `contracts`, `adoptions`. Beside it the record keeps who said it — the actor, with its
agency, and the run session holding the issue on the caller's box (`callerRunOf`) — and the reading of
a named commit. A mark naming nothing records `{}` and its answer says it names no evidence; one
naming none of `commit`, `landing` or `artifacts` also names the bodies that would, this project's
shape first (`packages/core/src/issues/landing-evidence.ts:evidenceFreeSentence`, ISS-1345). The answer
carries the same three (`said`, `by`, `commitReading`), its `detail` says them, and the issue detail
reads them back as `markSaid` (`markSaidOf`), which the web rail shows on the mark's date as who marked
it and what the repository read. Input of the wrong shape is still refused by name at its path: a
malformed sha, an unknown field, an artifact missing a key, a `liveReading` that is no URL or no
status.

Where the row already holds a stamp, the gated UPDATE moves nothing and the answer
describes what the row HOLDS, not which branch this call took. So the "your commit is not
what the column holds" clause compares the claim against the column. Comparing it against
the row the call happened to select tells a caller its own commit was overruled by that
same commit.

A `landing` is the one input that repeat does not answer: where a mark stands and the landing sent
is not the one it names — a corrected typo, or a landing sent over a mark naming none — the call is
refused `MARK_ALREADY_STANDS` (`standingMarkRefusal`), naming what stands and, as the correction,
clearing the mark with `DELETE /api/issues/:id/merge` (`packages/core/src/issues/landing-evidence.ts:CLEAR_THE_MARK`, which
every such refusal words it with) then marking again, and neither the row nor the thread is written. The first stamp wins for the landing
as for `merged_at`, with one exception: a host merge of a change request delivering the issue that
lands after the stamp moves it, since an issue delivered across several requests lands at the last
(`packages/core/src/issues/merge-record.ts:recordIssueMerge`). A `200` that kept the old landing while the caller was told it had sent the
evidence is what this replaced (ISS-1327). The exact landing re-sent is answered `already_merged`
like any other repeat.

One mark is written over by a landing or an assertion: one naming no evidence — no observed commit,
no landing, no artifact, no paths a box read, and no commit claimed on its trail
(`packages/core/src/issues/mark-trail.ts:evidenceFreeMarkSql`). The next mark naming a `commit`,
`landing` or `artifacts` amends it in place (`packages/core/src/issues/merge-record.ts:recordIssueMerge`,
`amendsEvidenceFree`), keeping its `merged_at` unless it names when the work landed, and both trail
records stand, so who said what stays read (ISS-1345, FB-755: `{}` sent to read the shape kept the
evidence out). The columns alone cannot tell `{}` from a mark at a commit the repository did not
vouch for, since no column holds an asserted claim, so the trail is read: a mark whose commit claim
stands there is never written over by another. Another commit no host or repository vouched for,
named with no `changedPaths` over it or over a mark claiming none, is refused `MARK_ALREADY_STANDS` on `/commit`
(`packages/core/src/issues/landing-evidence.ts:standingClaimRefusal`), naming the clear and re-mark
that add a follow-up landing, or on a closed issue the correction door; the same commit re-sent is
answered `already_merged`. A `200` that dropped the commit while saying it was recorded as the call's
claim is what this replaced (ISS-2367).

On a project that releases through change requests the landing is the host's merge
(`packages/core/src/issues/host-mark.ts:hostMergeOfMark`). One that holds the marked commit moves the mark forward by the same
rule, carrying its request's head (`packages/core/src/issues/merge-marker.ts:applyMergeMarker`).

## A merge stamps only the issues it landed

A link is what a change request says it delivers; the commit is what landed. Every stamp a change
request's merge would write — Forge's own merge (`POST /api/issues/:id/merge-pull-request`) and the
projected merge a mark rests on — is taken only where the commit is the issue's landing
(`packages/core/src/issues/merge-identity.ts:mergeIdentityOf`): its subject declares the issue by
`declaredIssueSeqs`, the rule above, or it names the change request it merged (GitLab's `See merge
request …!12`, GitHub's `Merge pull request #12` or `(#12)`) and that request links the issue, as one
request delivers every issue it names (REQ-63 BC-4). The request Forge merged itself is named by the
merge. A commit the repository cannot read is not checked and stamps nothing.

Anything else is refused by name and written on the issue as an `issue.mergeStampRefused` activity
row with the commit, the target, the route and the reason (`recordRefusedStamp`); the merge route
answers each beside the merge as `refusedStamps`. So a request GitLab marks merged because its
commits landed through another one — sharing its head, its links naming issues renumbered since
(adminhub-fe !1979 and !1982, 2026-10-26) — stamps nothing that is not its commit, and never
supersedes the mark an issue holds from its own merge. Every stamp written carries its actor, so its
`issue.updated` row is written too.

Forge's own merge writes nothing onto a linked issue other than the one the call names that is
already `closed` or `dropped` (`packages/core/src/issues/merge-stamp-skip.ts:overIssueStampSkip`,
ISS-1027): an issue that is over takes no landing from another issue's merge. It is answered as
`skippedStamps` with its status and the reading that named it, and `linkedIssues` names, for every
issue the request links, that reading — `branch-lead` (`fix/iss-n-…`), `branch-tail`
(`feat/…-iss-n`), `title` or `body` — and whether it was stamped, skipped, refused or already held.
A delivery branch names one key: a digit suffix after it (`fix/x-iss-50-2`, a run's attempt number)
is no second key (REQ-63 BC-4 r11). adminhub-api MR 5162 had stamped ISS-2, closed and unrelated,
that way. A `batch-iss-54-69` branch names every key it lists, the first read as `branch-lead` and
each after it as `branch-tail`. A title's host draft marker (`Draft:`, `[Draft]`, `WIP:`, `Draft -`)
hides no key after it, and a `Batch` lead word takes the key list after it, where the slash shorthand
`ISS-103/105` gives a bare number the prefix before it (ISS-980, FB-546). The whole rule is
`packages/core/src/issues/head-ref-link.ts:CHANGE_REQUEST_LINK_RULE`.

A request named by `pullRequest` that the projection does not hold for the issue is read from the host
once and re-projected before the merge refuses it, so a request whose title changed on the host, or
whose create answer could not be written, is linked by that read
(`packages/core/src/integration-door/stored-pull-request.ts:resolveStoredPullRequest`). Refused,
`NO_PULL_REQUEST` names what the projection holds for that request — its branch, its title and the
issues it links — and the linking rule (ISS-980).

A closed issue whose mark holds such a misread commit is corrected in place by
`POST /api/issues/:id/merge/correction` `{ commit, reason, misread?, mergedAt? }`
(`packages/core/src/issues/merge-correction.ts:correctClosedMerge`), under the `project.write` the
mark takes. It never moves the status, clears the misread request's head, and writes an
`issue.mergeCorrected` row naming who, the commit replaced, the commit named, the reason and the
misread source, beside the `issue.updated` row (`via: correction`). Refused by name: an issue not
`closed` (`CORRECTION_REQUIRES_CLOSED`), a commit not a whole sha (`COMMIT_NOT_WHOLE`), no reason
(`CORRECTION_REASON_MISSING`), the commit the mark already holds (`MARK_ALREADY_STANDS`).

An unmark, `DELETE /api/issues/:id/merge`, on an issue that is not `closed` owes `{ reason }`
(`packages/core/src/issues/landed-at.ts:unmarkReasonOf`; refused `UNMARK_REASON_MISSING`, and a mark sent a
`reason` is refused `MARK_TAKES_NO_REASON`). It writes an `issue.mergeUnmarked` row naming the actor, the
reason, the commit withdrawn and when it landed (`packages/core/src/issues/mark-trail.ts:recordMarkTrail`),
read on the issue's activity beside the `issue.mergeMarked` rows. A closed issue is still refused
`UNMARK_REQUIRES_NOT_CLOSED` and takes the correction above.

A request whose head is the branch work lands on, or a declared promotion's source
(`packages/core/src/project-config/promotion-path.ts:promotionSourcesOf`), promotes what already
landed and is nobody's landing (REQ-45 BC-16): its links
never make its commit an issue's, and a mark never rests on it. adminhub-api !5020 (`release/stg`
into `release/production`, 2026-10-27) had overwritten ISS-23/24/25's own merges with its commit.

## A merge the host reports writes nothing

The host's report of a merge (from a hook or from `POST …/change-requests/:number/refresh`) is the
projection row's state, and no event (ISS-822): nothing stamps an issue, files one or settles a
release from it (ISS-774, owner 2026-10-29: Forge tells the agent and the agent records). What it
leaves is owed, read from the projection
(`packages/core/src/issues/owed-merges.ts`): an issue a merged request delivers with no mark reads
"mark merged !N at <sha>" in its standing, waiting on its run or the master, and is listed in the
master's next pass (`owedMarks`); under a profile with `issue_before_code` off, a merge into the
default branch delivering no issue is owed the master as "file the issue for merge !N at <sha>"
(`owedFilings`, REQ-76 BC-8), answered by an issue whose mark names that commit. A change-request
release closes on Forge's own merge or on the agent's mark (`POST /api/issues/:id/merge`), never on
the report.

Such a merge is owed because its commit names no issue, so the mark cannot judge it by its subject:
a mark naming it is taken as the landing of the issue marking it, where that issue is of the same
project, the commit declares no issue, and no other issue answers it already
(`packages/core/src/issues/owed-merges.ts:owedFilingOfMark`, read by
`packages/core/src/issues/commit-landing.ts:readCommitLanding` and, for a mark on a project
releasing through change requests, `packages/core/src/issues/merge-identity.ts:mergeIdentityOf`
with `markNamed`). Anything else is still refused `COMMIT_NOT_THIS_ISSUE`, and a stamp a request's links
ask for never reads the rule. `OWED_FILING_DAYS` bounds only what the master is asked: a merge that
ages out while its filing is in flight is still taken. A mark an unmark withdrew, or one the first
stamp outranked, answers no filing, so the merge is asked for again.

## A merge whose answer was lost

Forge's own merge can reach the host and lose its answer: adminhub-fe !1994 merged at 8ab74c9f
through the relay, the answer timed out, and the route answered 500, which a caller reads as "merge
again". Where the host's merge call throws, or refuses in words that leave the merge unknown, core
reads the change request back (`packages/core/src/integrations/source-host/merge-unknown.ts`):
merged answers success with the landing it observed (`observedAfter` names what the call hit), and
its stamp is the commit's to identify; unmerged is refused `merge-unconfirmed`, naming the state the
read showed and never promising it will not land, since a merge the host is still making can land
after the read; and a read that fails too is refused `merge-outcome-unknown`, which says not to send
the merge again. A call on a request
already merged answers it merged (`alreadyMerged`) without merging again.

## A mark a merge check is owed for

Before the stamp, `refuseUncheckedMerge` (`packages/core/src/issues/mark-preconditions.ts`) asks
`uncheckedMergeRefusal` (`packages/core/src/issues/merge-check.ts`) whether this mark owes a merge
check: on the `git` shape, where the project document declares `validation.mergeCheck: required`,
or where the issue introduces an approved new pattern, whose catalog page the check asks for. Ahead
of that, where gate `patterns` is enforced, each pattern approved by then must have its page in the
change at the commit marked, or the mark is refused `PATTERN_ENTRY_MISSING`: a check that ran while
the pattern waited on its reviewer did not ask. Where a profile turns the gate off (`yolo`), the
mark asks no page, as neither the merge check nor the move to `awaiting_release` asks one. A pattern approved after the mark is
asked again against the change this mark names, at its approval and at the move to
`awaiting_release` (`packages/core/src/issues/pattern-entry.ts`).
Where one is owed, the commit the mark names — else the one the row or the newest implementation
handoff records — must be the head of a passing check recorded by `POST /api/issues/:id/merge-check`, read
from core's own `verification` records, never a caller's post of the same kind. Otherwise the mark
is refused `MERGE_CHECK_MISSING` naming what owed it and the heads that did pass, and writes nothing
(Issue to release r20 `rule-merge`, ISS-472). A merge the source host's webhook records does not
pass through here: it has already happened, gated by the host's own required check.

## What a landing says it changed

`issues.merged_artifacts` (0433) holds what a landing changed, one `{surface, ref, change}` per
artifact: `surface` is one of `LANDING_SURFACES` (`packages/contracts/src/landing-artifacts.ts`) —
`ui`, `api`, `logic`, `data`, `config`, `runner`, `design`, `adoption` — and `change` one of `added`, `changed`,
`removed`. A surface or change outside those is refused by name at the route. It is written in the
stamp's own UPDATE and cleared with it by `unmark`; `issues_merged_artifacts_chk` refuses a list with
no `merged_at`, or one that is empty or not an array. NULL is a landing naming nothing structured.

- **On any shape** the mark takes `artifacts` as the agent names them, beside a `landing` or alone
  (ISS-1017). A landing naming a design revision —
  `forge-workflow:<flow>@rev<n>`, or the sentence a design approval writes — is surface `design`
  without being told (`designLandingRef`), and a non-design artifact beside it is refused
  `ARTIFACTS_NOT_DESIGN`: a revision deploys nothing. Artifacts sent over a standing mark that names
  others are `MARK_ALREADY_STANDS`, as a landing is.
- **Carried by another issue.** An artifact the landing touched but another issue's own release
  ships takes `carriedBy` (that issue's key or id), said on the mark and never inferred
  (`packages/core/src/issues/carriage.ts:resolveCarriage`). It is stored as the carrier's key in this project, and
  refused by name where it cannot be shipped that way: a design revision (`ARTIFACT_CARRIER_DESIGN`),
  the issue itself (`ARTIFACT_CARRIER_SELF`), a key or id naming no issue of this project
  (`ARTIFACT_CARRIER_UNKNOWN`), a carrier `closed` or `dropped` (`ARTIFACT_CARRIER_SHIPPED`). A
  storefront release of the carrying-from issue reports it carried, not checked, while the carrier
  is open and outside that release, and refuses it by name otherwise; the carrier's landing inherits
  it (`artifactsCarriedFor`), so the carrier's own release verifies it
  (`packages/core/src/release-batch/provider-landings.ts:landingsOf`). The issue page says "Carried by" and "Carries";
  a release's What changes says "carried by ISS-N".
- **On git** a release also reads what a landing changed from its commit's changed paths against its
  first parent, beside any artifacts the mark named, sorted by the project document's `surfaces` —
  ordered `rules` of globs per surface, first match wins, and `ignore` for paths that ship nothing.
  forge-core's own map is `packages/core/tests/fixtures/forge-core-surfaces.json`, which a project
  on that tree copies into its document; no repository name brings a map. A project declaring none
  has its paths shown unclassified, never sorted by a guess. The paths come from one of two readers,
  and the release read names which:
  - `host` — Forge observed the merge (`merged_commit_sha`), and the source host lists the commit's
    files (`changedFilesOf`).
  - `box` — the project has no source host Forge can read, so `forge-runner api`, carrying a mark that
    names a `commit` its checkout holds, adds `changedPaths` (`git diff --name-status <first parent>
    <commit>`, paths only; a changed file whose text differs in its layout alone goes `formatOnly`,
    which invalidates no lesson anchored to it, `lessons/anchors.ts:anchorMet`). The mark stores them
    in `merged_paths` labelled `read: 'box'`
    (`markReadPaths`, `recordReadPaths`): the box's reading of its own checkout, not a merge Forge
    observed. Paths read at another commit than the mark names are `CHANGED_PATHS_UNMATCHED`, paths
    outside git `CHANGED_PATHS_NOT_THIS_SHAPE`, and paths over a standing reading of another commit
    `MARK_ALREADY_STANDS`.

  A mark with neither has no paths to read.
- **A design approval** writes the revision's `design` artifact on either shape (below). On git, an
  observed commit on the same issue is still read, and its artifacts are named beside the revision;
  with no observed commit and no box-read paths the revision is named and the rest reads unread, so
  the issue is listed under `unclassified` and the release never reads as shipping nothing. A mark
  naming a `commit` over that design-only stamp is read from the repository whoever marks it
  (`packages/core/src/issues/merge-mark-kind.ts:designOnlyStamp`,
  `packages/core/src/issues/merge-marker.ts:overDesign`) and stamped `observed` beside the revision;
  where the repository cannot vouch for the commit and no box-read `changedPaths` came with it, the
  mark is refused `MARK_ALREADY_STANDS` naming the revision and the read's refusal, never answered
  `already_merged` (FB-105: ISS-350 in 0.4.0-dev.113 changed code and read as a design revision alone).

- **An adoption record** writes one `adoption` artifact per adopted version, on either shape (below).
  Only the mark writer stamps one: an `adoption` artifact sent in `artifacts` is refused
  `ARTIFACTS_ADOPTION_BY_HAND`, so the surface always names a record Forge read.
- **Outside git.** A mark naming artifacts and no commit, neither stamped nor claimed, and no read
  paths names a change no build holds: a console's config, a CMS entry (agenfold ISS-272). Closed
  met in scope, it shipped on its own record and waits for no release
  (`packages/core/src/issues/waiting-for-release.ts:outsideGitMarkSql`, ISS-1129); at
  `awaiting_release` its holder's close is what ships it.

The release read (`packages/core/src/release-batch/landing-surfaces.ts`) groups them into the release's
`changes`: per surface its artifacts and the issues touching each, `design` marked as shipping
nothing, and a risk where the data says so — a `data` artifact removed or changed, an `api` artifact
removed. An issue whose landing leaves anything unnamed — all of it, a commit not read, or paths no
rule claims — is listed under `unclassified` with why, so the summary never reads complete when it
is not. Rows marked before 0433 are not backfilled: their prose landings read `unclassified` with
why, an amnesty that ends as each of those issues releases.

## What an adoption record writes

A consumer issue whose whole deliverable is adopting a contract version — its links and interface
moved to the version, no code changed — has no commit to mark (catalog-fe ISS-36, 2026-10-28). It lands on its adoption record instead (REQ-5 BC-17):
`POST /api/issues/:id/merge` carrying `adoptions`, each `<project>/<contract>@<version>`.

- **What is read.** `packages/core/src/ecosystem/adoption-record.ts:readAdoptionRecord` reads each
  named version off the rows, never the caller's word: the version recorded on the provider, the
  project's interface consuming the contract built against it, and every link the project holds to
  the contract pinned at it. The first that does not hold is refused `ADOPTION_NOT_RECORDED` naming
  what was read instead.
- **What it never stands in for** (BC-18, `packages/core/src/issues/adoption-mark.ts:adoptionOf`). An
  issue carrying code evidence — an implementation handoff's commit or files, a recorded branch, a
  merged commit (`packages/core/src/issues/work-evidence.ts:codeEvidenceOf`) — is refused `ADOPTION_BESIDE_CODE` naming it, and
  so is a mark sending `commit`, `changedPaths`, `landing`, `artifacts` or `target` beside
  `adoptions`, or one over a merge Forge observed for the issue. A code-carrying issue lands on its
  commit as before. Where the only evidence is a branch, the refusal names clearing it
  (`workState: { branch: null }`). Adoptions sent to an issue already marked on something else are
  refused `ADOPTION_MARK_HELD`, naming the mark to clear first, never dropped.
- **What it is not held to.** An adoption holds on the version it names: a version the provider
  approved since is no refusal of the mark (`packages/core/src/issues/merge-marker.ts:preflightMark`), only a
  notice on the thread naming it for the next round. `contracts` beside it are still held to the
  current version.
- **What is written.** The stamp's own UPDATE (`packages/core/src/issues/merge-record.ts:recordIssueMerge`, evidence `adopted`)
  sets `merged_at` and one `adoption` artifact per version, no commit; outside git it also names the
  landing (`packages/core/src/issues/merge-mark-kind.ts:adoptionLandingOf`), so the shape reads it as landed. The mark kind
  read off the columns is `asserted` on git and `landed` outside it; the answer and the audit
  comment say instead that it is an adoption record and what was read
  (`packages/core/src/issues/merge-mark-kind.ts:describeAdoptionMark`). The merge check and review judge a commit, so an
  adoption mark asks neither, and a change-request project's host merge is not asked for: an
  adoption has no change request.
- **How it closes.** The `merged` guard (`packages/core/src/issues/merged-at.ts:mergeNotRecorded`) takes an adoption-only mark
  (`packages/core/src/issues/merge-mark-kind.ts:adoptionOnlyStamp`) while its record still holds and refuses it naming the
  record once it does not (`packages/core/src/issues/adoption-delivery.ts:readAdoptionDelivery`), on every shape. The
  `released` guard closes it from `awaiting_release` without a release, as it does a design-only
  issue: the record is what shipped. A mark whose links moved off the version closes only once the
  version is adopted again or the mark is cleared and the code that moved it lands.

## What a design approval writes

A workflow design revision drawn under a design issue is that issue's deliverable, so approving it is
where the work landed. `decideDesignAs` (`packages/core/src/workflows/design-service.ts`) records it in
the decision's own transaction through `markApprovedDesign` (`packages/core/src/issues/design-landing.ts`),
whose one write is `recordDesignLanding` here, its `issue.updated` carrying `via: 'design'`. Where it
writes, it sets `merged_artifacts` to the design artifacts the mark carries with the revision's own,
`<flow>@rev<n>`: over a mark naming design artifacts alone the revision joins them, replacing only an
earlier revision of its own flow (`packages/core/src/issues/merge-mark-kind.ts:joinedDesignArtifacts`), so an issue drawing several
designs keeps each approved one (FB-140); over any other mark it is the one artifact.

An issue linked as the build of a workflow (`workflow_builds`, `POST …/workflows/:workflow/builds`) is a
build issue: its deliverable is that build, so a revision drawn under it is not its landing. The
approval writes no mark there and posts a notice naming the revision as evidence, the build it delivers
and the mark it leaves; the decision answers `designIssue.action` `evidence`, `why` naming the workflow it
builds. The link is the one signal Forge holds of what an issue delivers — the same link
`WORKFLOW_DESIGN_ISSUE_IS_BUILD` keeps apart from the drawing issue of one workflow — so an issue with no
build link is read as a design issue. Measured on dev.87, 2026-10-07: HOP ISS-69, building
`hop-product-tour`, carried `merged_at` from the approval of `hop-attention-queue-ux` revision 1 while open
and unbuilt; the forecast read it landed, and its build's own landing would have met
`MARK_ALREADY_STANDS`. Migration 0435 clears the marks an approval wrote on an unreleased build issue,
attributing each by the approval's notice at its stamp, and aborts naming any it cannot attribute. On a
design issue the table below holds:

| shape | the row holds | the approval |
|---|---|---|
| `outside_git` | no mark, or a mark somebody's word wrote (`asserted`, `landed`) naming no artifacts | stamps `merged_at` and sets `merged_landing` to the approved revision — `repointed` where a mark stood, the landing it replaced named in the notice it posts |
| `outside_git` | a mark naming only `design` artifacts | stamps `merged_at`, joins the revision to them, and sets `merged_landing` to name every one (`packages/core/src/issues/design-landing.ts:designsLandingOf`) — `added` where another design stays beside it, the notice naming those; `repointed` where it replaced the only one, an earlier revision of its own flow |
| `outside_git` | a mark whose artifacts name a surface other than `design` | keeps it: that is the code the issue landed, and taking it for the design would make the issue design-only |
| `outside_git` | a merge Forge `observed` | keeps it |
| `git` | no mark | stamps `merged_at` (`asserted`: a git mark names no revision; the notice names it) |
| `git` | the stamp a design approval alone wrote (`packages/core/src/issues/merge-mark-kind.ts:designOnlyStamp`) | keeps its `merged_at` and joins the revision to its artifacts — `added` or `repointed` as outside git |
| `git` | any other mark | keeps it |

A dropped, closed or archived issue, and a project with no project document, are not marked; the
decision's answer says which (`designIssue.action` `none` with its `why`). A closed issue was
met in scope on the mark it carried, which a release that carries it reads, so an approval after the
close leaves it as it closed and posts a notice saying so. This is the one place a mark standing
on somebody's word is replaced rather than refused `MARK_ALREADY_STANDS`: a landing written at
propose names a revision that was not yet approved, and the approval is better evidence than that
word (ISS-262). Like every mark it moves no status.

A design issue whose approval stamp was cleared (`DELETE /api/issues/:id/merge`), or that holds an
approved revision and was never stamped, is marked again on it (ISS-570, REQ-45 BC-4): a mark naming
no `commit`, `landing`, `artifacts` or `changedPaths`, on an issue with no code evidence
(`packages/core/src/issues/work-evidence.ts:codeEvidenceOf`), stamps per workflow the newest
approved revision the issue drew (`packages/core/src/issues/design-delivery.ts:approvedDesignsDrawn`)
through the approval's own write, `recordDesignLanding`, whoever marks it
(`packages/core/src/issues/design-mark.ts:stampDesigns`). The answer and the audit comment say the mark
is that design (`packages/core/src/issues/design-mark.ts:designStampDetail`), and no merge check is
asked, since no commit landed. It never stands in for code: an issue carrying a branch, a commit or a
handoff is marked as before, a build issue draws no revision that counts, and a merge Forge observed
for the issue is stamped as code. With no approved revision the mark is the marker's bare word, an
`asserted` mark naming no design (ISS-1017), and the close still asks the approval
(`DESIGN_NOT_DELIVERED`).

Whatever the shape, an issue whose mark is the design's alone is design-only: it closes through
`design_delivered`, and `awaiting_release` refuses it `MERGE_DESIGN_ONLY`
(`packages/core/src/issues/merged-at.ts:mergeNotRecorded`), since no release roster carries it
(`packages/core/src/release-batch/create.ts:withoutDesignOnly`). Outside git it once entered
`awaiting_release` on its design landing and stood there with no release ever taking it.

The forecast (`packages/core/src/forecast/`) does not read an issue landed by `merged_at` alone: it reads
landed by status — `awaiting_release` or `closed` — so an open issue carrying a mark is forecast as work,
holds its dependents, and is no sample of the landed history.

## What a mark does to the issue

Nothing beyond the record. Recording a landing — a mark on either door, a design approval, or the
source host's merge webhook — writes the merge columns and moves no status and no hold (owner decision 2026-10-04,
workflow `issue-lifecycle` rev 8). The run that holds the issue moves it `in_progress` →
`awaiting_release` itself, an edge that asks for the recorded merge (`MERGE_NOT_RECORDED`) and no
verdict: verdicts are judged on the release that carries the work, and a failing one reopens the
issue (REQ-45 BC-1, BC-2). When the run ends without moving it, the kernel hands the issue back to the
status the run took it from, unless its work landed: a recorded mark the issue was not reopened after
(`packages/core/src/pipeline/wedge-landed.ts:landedWorkStands`, the reconciler's own reading) keeps it
where it stands, and the issue records why (`issue.handBackKept`,
`packages/core/src/devices/run-issue-return.ts`). A run's end hands back its lease and never undoes a
landing (adminhub-fe ISS-50, 2026-10-26). `awaiting_release` → `closed` is the issue met in scope:
written by the run holding it (`NOT_THE_HOLDER` for anyone else) over its recorded release note
(`packages/core/src/issues/close-note-guard.ts:closeNoteFault`, `CLOSE_RELEASE_NOTE_MISSING`), each
criterion it did not meet moved out first (`packages/core/src/issues/close-in-scope.ts`,
`CLOSE_CRITERION_UNPLACED`), or by a release
that claimed it, and it needs the merge either way (`CLOSE_REQUIRES_SHIPPED`). Either close is refused
while the issue's criteria text holds words and no live criterion was read from it
(`packages/core/src/issues/close-in-scope.ts:criteriaTextUnread`, `CLOSE_CRITERIA_TEXT_UNREAD`): its
holder adds them once first (`packages/core/src/issues/criteria/late-add.ts:lockReading`). On a project with
no production environment that release is the recorded landing
(`packages/core/src/release-batch/recorded-landing.ts:recordLanding`), which keeps the commit the
agent names as evidence, never checked, and records an issue whose mark names no commit with its build
said unread.

A design-only issue — its mark names design artifacts and nothing else, no commit and no read paths
(`packages/core/src/issues/design-delivery.ts:designOnlyMarkSql`) — ships nothing a release carries.
An agent closes it from any live status but a park (a park returns first, REQ-2 BC-9) once every
design revision it delivers is approved, the
`design_delivered` edge (`DESIGN_NOT_DELIVERED` otherwise); from `awaiting_release` the release guard
takes the same delivery. The approval itself still moves no status. A release roster leaves such an
issue out, and a release batch naming only design-only issues is refused `RELEASE_ALL_DESIGN_ONLY`
(REQ-45 BC-4).

## A mark written after the release that shipped it

An issue can be marked merged after a release whose range already holds its work. That release never
claimed it, so a later cut would find nothing of it new. Forge does not settle this itself (ISS-774,
owner 2026-10-29: Forge tells the agent what is owed and the agent records it; no read, sweep or cut
asks the repository). It reads the shape from its own rows
(`packages/core/src/release-batch/shipped-in.ts:shippedInOwed`): the issue waits unclaimed at
`awaiting_release`, its landing (`merged_at`) is no later than a shipped release's cut, and its current
mark (`packages/core/src/issues/mark-trail.ts:currentMarkTimes`, the newest stamped mark with no unmark
after it) was recorded after that cut.

Such an issue owes its agent a record. The sweep holds it `RELEASE_SHIPPED_IN_OWED` (owed by the agent,
naming the releases it may have shipped in) and cuts nothing for it, and the release gate names it
under the same code, so no cut carries it. The agent checks with its own git which release holds the
landing and records it: `POST /api/projects/:id/shipped-in-records` with `issueId`, `version` and
`evidence` (`packages/core/src/release-batch/shipped-in.ts:recordShippedIn`). A version closes the
issue through the release's own close (`closeRoster`, after `claimIssuesForRelease` onto that run): a
draft closes only so (`CLOSE_ONLY_BY_RELEASE`), and the run's `rosterClosed` names it; it gets a notice naming the
version and the agent's evidence, and `release.shipped` is told again naming it. `version: null` says no
shipped release holds it, and the next release takes it. Forge refuses only what its rows contradict: a
version no release of the project shipped (`RELEASE_SHIPPED_IN_UNKNOWN`), a release cut before the
issue landed, which cannot hold it (`RELEASE_SHIPPED_IN_BEFORE_LANDING`, ISS-759), and an issue not
waiting unclaimed with a mark (`RELEASE_SHIPPED_IN_NOT_WAITING`).

A record closes its issue at once, so one that named the wrong release is corrected, never recorded
twice (ISS-846): the same call with `corrects`, the version the issue ships in now, and a `reason`
(`packages/core/src/release-batch/shipped-in-correct.ts:correctShippedIn`). The new version passes
every check a first record passes (`packages/core/src/release-batch/shipped-in.ts:shippableRelease`). The issue stays `closed`; the
release it now ships in lists it under `rosterClosed`, and the one it replaces keeps the record that
named it, lists the issue under `rosterSuperseded`, which every reader of what a release carries
subtracts (`packages/core/src/release-batch/versions.ts:issueIdsOf`,
`packages/core/src/pipeline/release-runs.ts:shippedReleasesOf`),
and both keep the correction with who, when and why under `shippedInCorrections`. The issue's
activity records `issue.shippedInCorrected` and a notice names both versions. Refused by name:
`corrects` other than the version it ships in now (`RELEASE_SHIPPED_IN_CORRECTS_MISMATCH`), no
`reason` (`RELEASE_SHIPPED_IN_REASON_MISSING`), `reason` without `corrects`
(`RELEASE_SHIPPED_IN_REASON_UNUSED`), the version it already ships in
(`RELEASE_SHIPPED_IN_CORRECTION_SAME`), `version: null` (`RELEASE_SHIPPED_IN_CORRECTION_NONE`), and
an issue no shipped-in record closed (`RELEASE_SHIPPED_IN_NOT_CORRECTABLE`), which takes the record
without `corrects`.

Two release runs make that record as their own (ISS-888, owner ruling `release-is-the-agents-record`),
by the same rule and through the same close. A release's finish records every issue waiting
unclaimed whose landing is no later than its cut and whose mark came after it as shipped in the
version it ships (`packages/core/src/release-batch/shipped-in-runs.ts:claimMarkedLate`), and lists what it
claimed and what it left out under `lateMarks` on the run; one it cannot close is held
`RELEASE_SHIPPED_IN_OWED` for its agent, naming why. An abort over a roster an earlier shipped release
may already hold (`packages/core/src/release-batch/shipped-in-runs.ts:settleAbortedShipped`) records each issue on the release its
`shippedIn` names; without one, or where that record is refused, the issue is held
`RELEASE_SHIPPED_IN_OWED` for its agent, never for a person, and no unattended cut takes it while the
hold stands. Every standing hold whose act is the agent's is on the master's owed work with its
command (`packages/core/src/release-batch/agent-owed-holds.ts:agentOwedHolds`).

An issue filed for a merge its project owed a filing for, and marked at that merge, landed before it
was filed, and no cut claims a `draft`. The same record takes it from `draft`
(`packages/core/src/issues/owed-merges.ts:filingAnsweredBy`): its observed landing is a merge the
project owed a filing for that no other issue answers. Forge's rows say nothing about which release
holds such a merge, so the record asks the repository whether the release's own commit, the one it
was verified serving, contains it: `RELEASE_SHIPPED_IN_NOT_CONTAINED` where it does not,
`RELEASE_SHIPPED_IN_UNVERIFIED` where the repository cannot answer. What production serves now is not
read, so the first release to ship the merge or any later one descending from it holds it.
`version: null` is refused for it, since no cut carries a draft. The issue closes along the
`draft` → `closed` edge (issue-lifecycle revision 24), whose `filing_released` guard asks that a
release claimed it (`packages/core/src/issues/filing-close-guard.ts:filingReleasedGuard`); a
design-only draft closes along it on its approved design as before, and any other draft is refused
`DESIGN_NOT_DELIVERED`. Until its record closes it, such a draft stays on its master's owed work
(`packages/core/src/issues/owed-merges.ts:filingsMarked`): "marked, awaiting a release that contains
the merge" while no shipped release was cut after it landed, then naming the oldest such release and
the shipped-in call to make, read from Forge's rows and never the repository.

## What counts as landed: any mark, on every shape

<!-- doc-citation: unchecked `ARTIFACTS_NOT_THIS_SHAPE` `NO_WORK_EVIDENCE` `RELEASE_LANDING_UNRECORDED` `TARGET_REQUIRED` `trg_issues_closed_means_shipped` — named as gone: four refusals deleted with ISS-1017 and the trigger 0619 renamed -->

`packages/core/src/issues/landing-evidence.ts` is the one answer, and every door that decides
whether an issue is marked calls it: the `merged` guard
(`packages/core/src/issues/merged-at.ts:mergeNotRecorded`), the release-record door's
`RELEASE_WORK_UNMERGED` and the mark writer. The release batch's finish closes through the same
transition, so it reads the same answer. **Any mark counts** (`landingShortfall`: the row carries
`merged_at`), whatever it names and whatever the project's shape: whether work is done is the agent's
call (owner, 2026-11-05, ISS-1017). Before that the shape decided which kinds counted — on `git`
`asserted` or `observed`, outside git `landed` or `observed` — and the mark writer refused a `landing`
on git (`LANDING_NOT_THIS_SHAPE`), a missing `target` on git (`TARGET_REQUIRED`), artifacts on git
(`ARTIFACTS_NOT_THIS_SHAPE`) and a missing landing outside git (`LANDING_REQUIRED`); all four are
gone with the code that computed them. An issue closes when its criteria are met in scope (ADR
0014), and an issue carrying no mark at all is refused `MERGE_NOT_RECORDED`
into `awaiting_release` and `CLOSE_REQUIRES_SHIPPED` into `closed`. Under release mode `none` the
recorded landing records an issue whose mark names no commit, saying its build is unread, where it
refused `RELEASE_LANDING_UNRECORDED`.

The shape still says how evidence is read. `landingShapeOf` reads the project document's
`source.type` (`project_config_documents`): `git` lands in `git`; `storefront` (the store is the
source of truth) and `none` (no managed source) land `outside_git`; any other stored value is refused
by name. On `git` a named commit is read from the repository and a release reads a landing commit's
changed paths; `changedPaths` describe a commit, so outside git they are refused
`CHANGED_PATHS_NOT_THIS_SHAPE`. A project with no project document has no shape (`null`), and the mark
writer takes only a mark naming the delivery alone (`landing` or `note`, no commit, paths, contracts
or adoptions), read as outside git, since Forge knows no repository there
(`packages/core/src/issues/landing-evidence.ts:undeclaredLandingShape`). Any other mark is refused
`PROJECT_DOCUMENT_NOT_FOUND`, naming both acts; the issue detail answers `landingShape: null`. Nothing defaults an undeclared project to `git`. The release chain
is NOT the discriminator: a one-entry chain (`publish`) says how a release is deployed, and forge-dev
is such a project and lands every change in git.

An ops delivery was made by hand and no run ever held its issue: on a project with no repository (no
project document, or `source.type` `none`), an `open` issue whose mark names no commit and no paths
moves to `awaiting_release` and then to `closed` with no claim
(`packages/core/src/issues/ops-delivery.ts:opsDeliveryGuard`). A run that holds it keeps the move.

An observed stamp names its target with its commit, read where the commit was: the merged request's
base branch, or the branch the repository holds the commit on. A mark's `target` fills
`merged_target` only where no observed commit stands; beside one it is recorded as the mark's claim
(`packages/core/src/issues/merge-paths.ts:recordMergeTarget`; catalog-fe ISS-11..19 held
`release/stg` for merges into `dev` before this). A host merge also records the request's head in
`merged_head`, with whether Forge read from the host at the merge that the head's tree is the merge
commit's; a verdict judged at that head counts for the landing only where it did
(`packages/core/src/release-batch/landed-weighing.ts:atMergedHead`). A mark standing on a request's
host merge records the head the projection holds, its tree read from the host at the mark
(`packages/core/src/issues/host-mark.ts:withRequestHead`, ISS-1168); it fills a stamp of that commit
holding no head and never replaces another.

A refusal of the `merged` guard names the mark route (`MARK_ROUTE`): `POST /api/issues/:id/merge`
naming what the agent has, or nothing. The issue detail answer carries `landingShape`, so the web
rail's Mark merged form asks for a landing outside git and a target on git.

`trg_issues_closed_means_merged` (0619, which renamed 0304's `trg_issues_closed_means_shipped`)
requires `merged_at` alone: it is the floor raw SQL cannot route around. Whether the work is live
is read from the release record (`packages/core/src/pipeline/release-runs.ts:shippedReleasesOf`),
never from `closed`.

## A project that releases through change requests

Where the project document declares `release.changeRequests`, only the host's merge of a change
request into the project's target branch (`source.git.defaultBranch`) lands, so there a mark's word
alone does not land the work (REQ-71, ISS-672). The mark writer
(`packages/core/src/issues/host-mark.ts:hostMergeOfMark`) takes a mark only over a host merge into
that branch: the merged request linking the issue whose commit is its landing (`identifiedMergeForIssue`), a `commit` that is the
merge commit of a request the host reported merged into it (`packages/core/src/issues/host-landing.ts:hostMergeNamed`), or a `commit`
the branch contains, read through the binding's source host (`hostBranchLanding`: GitLab's commit
refs, GitHub's compare), as catalog-api ISS-3's c988d627 on GitLab `dev` was. Each is stamped
`observed` at the host's sha; a branch landing is stamped when the host was read holding it, since
the commit's own date can be long before it reached the branch. A mark naming any other `target` is
refused, and so is any other mark, `MARK_NOT_A_HOST_MERGE`, naming
what was checked and writing nothing, and the refusal says to open or update a change request
that links the issue, which the master merges through `POST /api/issues/:id/merge-pull-request`
once the release is approved. A host that cannot be read refuses the mark `MARK_HOST_UNREACHABLE`;
it is never taken unchecked. A design approval's stamp
is the approval's own write (`recordDesignLanding`) and stands as before.

Every read of "landed" takes one predicate, `packages/core/src/issues/host-landing.ts:landedSql`: on such a project a
`merged_at` with neither the host's merge commit nor a linked request merged into the target branch
no earlier than it does not read as landed, so a stamp written before this rule (catalog-api ISS-12, 2026-10-22)
asks nobody to judge a landing that never happened, and the `merged` guard refuses
`awaiting_release` on it unless an open linked request carries the issue.

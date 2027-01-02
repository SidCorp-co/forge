// The registry of what core says (`said.ts`): every sentence key, its English template and the kind
// of each value it carries. Core builds its English text from these templates, so the text and the
// structured form cannot disagree; a reader in another language holds its own template per key
// (web-v2's copy files, composed by `product-copy.ts`), and a contract test refuses a key one language lacks.

import type { SaidEntry } from "./said.js";

export const SAID = {
	"standing.act.carryOrUnlink": {
		en: "name its other issues in this release, or unlink them",
	},
	"standing.act.recordExternalDeploy": {
		en: "record the release once its deploy lands",
	},
	"standing.act.cutAndApprove": {
		en: "cut a release and approve it; its merges close it",
	},
	"standing.act.openChangeRequest": {
		en: "open a change request{on}",
		vars: { on: "said?" },
	},
	"standing.gate.checkRed": {
		en: "The {check} check is red on the commit this release would deploy.",
		vars: { check: "name" },
	},
	"standing.gate.title.checkRed": { en: "Gate check red" },
	"standing.gate.checkPending": {
		en: "The {check} check has not finished on the commit to deploy.",
		vars: { check: "name" },
	},
	"standing.gate.title.checkPending": { en: "Gate check pending" },
	"standing.gate.checkSilent": {
		en: "The {check} check has not reported on the commit to deploy.",
		vars: { check: "name" },
	},
	"standing.gate.title.checkSilent": { en: "Gate check silent" },
	"standing.gate.checkUnread": {
		en: "The {check} check could not be read from the source host.",
		vars: { check: "name" },
	},
	"standing.gate.title.checkUnread": { en: "Gate check unread" },
	"standing.act.fixGateCheck": { en: "fix the red check, then cut again" },
	"standing.act.waitGateCheck": { en: "wait for the check to finish" },
	"standing.act.reviveGateCheck": {
		en: "get the check to report, or declare no gate",
	},
	"standing.act.restoreHostRead": { en: "restore the source host read" },
	"standing.gate.changeRequestCarries": {
		en: "A change request also delivers an issue this release does not carry.",
	},
	"standing.gate.changeRequestMissing": {
		en: "{subject} {verb} no open change request.",
		vars: { subject: "said", verb: "agreement" },
	},
	"standing.gate.throughChangeRequests": {
		en: "This project releases by merging its change requests after approval.",
	},
	"standing.gate.title.changeRequestCarries": {
		en: "Request carries other work",
	},
	"standing.gate.title.changeRequestMissing": { en: "Request missing" },
	"standing.gate.title.throughChangeRequests": { en: "Released by merge" },
	"standing.gate.deployedOutside": {
		en: "Production deploys outside Forge; a release records that deploy.",
	},
	"standing.gate.title.deployedOutside": { en: "Deployed outside Forge" },
	"standing.gate.deployedOutsideCarries": {
		en: "Deployed outside Forge; its record also carries the closed {closed}.",
		vars: { closed: "saidSeries" },
	},
	"standing.gate.closedWithdrawn": {
		en: "{key} (taken by {v}, then reopened)",
		vars: { key: "key", v: "version" },
	},
	"standing.gate.promotionMissing": {
		en: "This release waits on a promotion change request carrying it.",
	},
	"standing.gate.title.promotionMissing": { en: "Promotion missing" },
	"standing.gate.outsideGitClose": {
		en: "{subject} landed outside git; close each met in scope.",
		vars: { subject: "said" },
	},
	"standing.gate.title.outsideGitClose": { en: "Landed outside git" },
	"standing.act.closeOutsideGit": { en: "close it met in scope, with no release" },
	"standing.gate.shippedInOwed": {
		en: "{subject} {verb} shipped earlier; use shipped-in-records ({versions}).",
		vars: { subject: "said", verb: "agreement", versions: "text" },
	},
	"standing.gate.title.shippedInOwed": { en: "Shipped-in owed" },
	"standing.gate.heldByEndedRun": {
		en: "{subject} {verb} claimed by an ended release.",
		vars: { subject: "said", verb: "agreement" },
	},
	"standing.gate.title.heldByEndedRun": { en: "Held by an ended release" },
	"standing.act.abortEndedRun": {
		en: "abort release {v}, saying what it carried",
		vars: { v: "version" },
	},
	"standing.act.recordShippedIn": {
		en: "record each issue on the release holding its landing, with shipped-in-records ({versions})",
		vars: { versions: "text" },
	},
	"standing.act.openPromotion": {
		en: "open the promotion change request at a judged head",
	},
	"standing.text": { en: "{text}", vars: { text: "text" } },
	"standing.who.named": { en: "{name}", vars: { name: "name" } },
	"standing.who.namesMore": {
		en: "{names} +{n}",
		vars: { names: "name", n: "count" },
	},
	"standing.act.none": { en: "" },
	"feedback.notice.autoVerified": {
		en: "Verified automatically after {n} days with no reply",
		vars: { n: "count" },
	},
	"feedback.notice.before": {
		en: "Shipped before release notices existed on this project ({date}).",
		vars: { date: "date" },
	},
	"feedback.told.message": { en: "a message from {by}", vars: { by: "name" } },
	"feedback.told.messageUnnamed": { en: "a message to the reporters" },
	"feedback.told.relayed": {
		en: "{by} told them outside Forge",
		vars: { by: "name" },
	},
	"feedback.told.relayedUnnamed": { en: "a member told them outside Forge" },
	"feedback.told.agentAsked": {
		en: "asked to confirm the fix",
	},
	"feedback.evidence.passes": {
		en: "{ref} passes on the running build.",
		vars: { ref: "key" },
	},
	"feedback.evidence.notYet": {
		en: "{ref} does not pass on the running build yet.",
		vars: { ref: "key" },
	},
	"feedback.evidence.noCriterion": {
		en: "This item names no criterion, so there is no check to show.",
	},
	"feedback.act.tellNow": { en: "Tell the reporter now" },
	"feedback.notice.noDedup": {
		en: "triage without dedup: the item's vector is {status}",
		vars: { status: "code" },
	},
	"feedback.notice.duplicateCheckNotRun": {
		en: "the duplicate check did not run: vector {status}",
		vars: { status: "code" },
	},
	"feedback.notice.duplicateCheckPending": {
		en: "the duplicate check has not finished",
	},
	"feedback.notice.noRelease": {
		en: "No release",
	},
	"feedback.notice.silent": {
		en: "{release} shipped it and sent the reporter no notice.",
		vars: { release: "version" },
	},
	"feedback.notice.turnedOff": {
		en: "The reporter turned this notice off: tell them yourself.",
	},
	"integrations.detail.disabled": { en: "integration disabled" },
	"integrations.detail.lastHealth": {
		en: "last health: {status}",
		vars: { status: "health" },
	},
	"integrations.detail.lastHealthWhy": {
		en: "last health: {status} — {detail}",
		vars: { status: "health", detail: "said" },
	},
	"integrations.detail.localPath": {
		en: "a local path no host serves; declare the hosted repository",
	},
	"integrations.detail.neverGithub": {
		en: "Never checked",
	},
	"integrations.detail.neverGitlab": {
		en: "Never checked",
	},
	"integrations.detail.neverTested": { en: "never test-connected" },
	"integrations.detail.noRepository": {
		en: "the project document declares no repository",
	},
	"integrations.detail.noneConfigured": {
		en: "no {provider} integration configured",
		vars: { provider: "name" },
	},
	"integrations.detail.readThrough": {
		en: "read through {provider} — last health: {status}",
		vars: { provider: "name", status: "health" },
	},
	"integrations.detail.readThroughNever": {
		en: "read through {provider} — never health-checked",
		vars: { provider: "name" },
	},
	"integrations.detail.switchedOff": {
		en: "the {provider} binding that reaches it is switched off",
		vars: { provider: "name" },
	},
	"integrations.detail.unreachedBind": {
		en: "Not connected to {host}",
		vars: { host: "name" },
	},
	"integrations.detail.unreachedConnect": {
		en: "Not connected to {provider}",
		vars: { provider: "name" },
	},
	"integrations.row.neverChecked": { en: "never health-checked" },
	"issues.blocker.actAnswer": { en: "Answer it" },
	"issues.blocker.actOpenBlocker": { en: "Open blocking issue" },
	"issues.blocker.actResumeAt": {
		en: "Resume at {status}",
		vars: { status: "statusLabel" },
	},
	"issues.blocker.actResumeRun": { en: "Resume run" },
	"issues.blocker.answered": {
		en: "The question this issue asked has an answer on the thread.",
	},
	"issues.blocker.boxReads": {
		en: "Its question was answered; a box will read the answer.",
	},
	"issues.blocker.designMany": {
		en: "Blocked by {keys}, which deliver designs not yet approved: {holds}.",
		vars: { keys: "key", holds: "text" },
	},
	"issues.blocker.designOne": {
		en: "Blocked by {keys}, which delivers a design not yet approved: {holds}.",
		vars: { keys: "key", holds: "text" },
	},
	"issues.blocker.finishBlockers": {
		en: "Finish the blocking issue(s) first.",
	},
	"issues.blocker.landedMany": {
		en: "Blocked by {keys}, which have landed and wait on a judge.",
		vars: { keys: "key" },
	},
	"issues.blocker.landedOne": {
		en: "Blocked by {keys}, which has landed and waits on a judge.",
		vars: { keys: "key" },
	},
	"issues.blocker.noLeftStatus": {
		en: "Its question was answered, but no left status was recorded.",
	},
	"issues.blocker.noResumeAt": {
		en: "Resume status unrecorded",
	},
	"issues.blocker.noResumeFromHold": {
		en: "Resume status unrecorded",
	},
	"issues.blocker.openMany": {
		en: "Blocked by {n} open issues.",
		vars: { n: "count" },
	},
	"issues.blocker.openOne": { en: "Blocked by 1 open issue." },
	"issues.blocker.otherQuestion": {
		en: "Its question was answered; another is still open ({ids}).",
		vars: { ids: "text" },
	},
	"issues.blocker.owesDecision": {
		en: "This issue waits for a person's decision.",
	},
	"issues.blocker.owesInformation": {
		en: "This issue is waiting for information — an answer to a question.",
	},
	"issues.blocker.owesResource": {
		en: "This issue waits for an account, a credential or data.",
	},
	"issues.blocker.paused": { en: "The issue is paused." },
	"issues.blocker.refused": {
		en: "Its question was answered, and returning it to work was refused: {code} — {detail}",
		vars: { code: "code", detail: "text" },
	},
	"issues.blocker.sentToRun": {
		en: "Its question was answered; the answer went to session {id}.",
		vars: { id: "text" },
	},
	"issues.blocker.staged": {
		en: "Its question was answered; on a staged project that moves nothing.",
	},
	"issues.blocker.stillWaits": {
		en: "Its question was answered, and the answer says it still waits: {why}",
		vars: { why: "text" },
	},
	"issues.blocker.stopped": {
		en: "This issue is stopped until a person acts.",
	},
	"issues.blocker.unreadable": {
		en: "What it waits on could not be read — read the thread.",
	},
	"issues.blocker.unrecorded": {
		en: "Its question was answered; nothing recorded what the answer did.",
	},
	"issues.blocker.waitsOnKey": {
		en: "Its question was answered; it still waits on {key}: {why}",
		vars: { key: "key", why: "text" },
	},
	"issues.blocker.whoAnswered": { en: "Resume it once the answer is enough." },
	"issues.blocker.whoBoxReads": { en: "The run on that box moves it on." },
	"issues.blocker.whoDecision": {
		en: "Whoever owns the call decides, then resumes it where it stopped.",
	},
	"issues.blocker.whoDesignMany": {
		en: "The design approver decides the revision {keys} deliver.",
		vars: { keys: "key" },
	},
	"issues.blocker.whoDesignOne": {
		en: "The design approver decides the revision {keys} delivers.",
		vars: { keys: "key" },
	},
	"issues.blocker.whoInformation": {
		en: "Anyone on the project can answer it; the question is below.",
	},
	"issues.blocker.whoLandedMany": {
		en: "A judge passes each criterion of {keys}.",
		vars: { keys: "key" },
	},
	"issues.blocker.whoLandedOne": {
		en: "A judge passes each criterion of {keys}.",
		vars: { keys: "key" },
	},
	"issues.blocker.whoNamesWhere": {
		en: "The master names where it goes, then resumes it.",
	},
	"issues.blocker.whoOtherQuestion": {
		en: "It moves on once that question is answered.",
	},
	"issues.blocker.whoPaused": {
		en: "The master resumes it when the work is wanted again.",
	},
	"issues.blocker.whoRefused": {
		en: "The master clears what the refusal names, then moves it on.",
	},
	"issues.blocker.whoResource": {
		en: "Supply it, then resume it where it stopped.",
	},
	"issues.blocker.whoResumes": {
		en: "The master resumes it.",
	},
	"issues.blocker.whoRunReads": {
		en: "That run moves the issue on once it reads the answer.",
	},
	"issues.blocker.whoSettles": {
		en: "{key} settles first; its blocks edge holds this issue until then.",
		vars: { key: "key" },
	},
	"issues.blocker.whoOrchestratorSupplies": {
		en: "A person supplies what it waits on; it resumes once they have.",
	},
	"issues.blocker.whoWaitOver": {
		en: "The master resumes it once that wait is over.",
	},
	"issues.gate.issue_busy.detail": {
		en: "Another job is already active on this issue.",
	},
	"issues.gate.issue_busy.who": { en: "Wait for the active run to finish." },
	"issues.gate.job_held_clears.detail": {
		en: "A step is held until its condition clears.",
	},
	"issues.gate.job_held_clears.who": { en: "No action" },
	"issues.gate.job_held_stays.detail": {
		en: "A step is held, and this hold does not clear itself.",
	},
	"issues.gate.job_held_stays.who": {
		en: "Fix the cause, then cancel the step.",
	},
	"issues.gate.retry_cooldown.detail": {
		en: "The step failed and waits out a cooldown before retrying.",
	},
	"issues.gate.retry_cooldown.who": {
		en: "No action",
	},
	"issues.gate.run_not_running.detail": {
		en: "The step is queued, but its run is paused or closed.",
	},
	"issues.gate.run_not_running.who": {
		en: "Resume the run, or cancel it and reopen the issue.",
	},
	"issues.gate.runner_stale.detail": {
		en: "Runners offline",
	},
	"issues.gate.runner_stale.who": { en: "Bring a runner back online." },
	"issues.gate.runner_too_old.detail": {
		en: "Every online runner is too old to claim work.",
	},
	"issues.gate.runner_too_old.who": { en: "Update the runner on that host." },
	"issues.pause.at": { en: " at {at}", vars: { at: "text" } },
	"issues.pause.byOperator": {
		en: "{base} An operator paused it.",
		vars: { base: "said" },
	},
	"issues.pause.heldBy": {
		en: "{base} It is held by {kind}{at}.",
		vars: { base: "said", kind: "text", at: "said?" },
	},
	"issues.pause.machine.detail": {
		en: "The run is paused until its condition clears.",
	},
	"issues.pause.machine.who": {
		en: "No action",
	},
	"issues.pause.operator.detail": {
		en: "The run is paused; no step dispatches.",
	},
	"issues.pause.operator.who": { en: "Resume the run, or cancel it." },
	"issues.pause.sweeper.detail": {
		en: "The run is paused for a reason this build lacks.",
	},
	"issues.pause.sweeper.who": {
		en: "No action",
	},
	"issues.rule.admitted": {
		en: "admitted and not withheld: the master owes it a run",
	},
	"issues.rule.approval": {
		en: "its work merged; a person approves each release on Releases",
	},
	"issues.rule.approvalAsked": {
		en: "waiting for approval of release {v} by {who}",
		vars: { v: "version", who: "said" },
	},
	"issues.rule.approved": {
		en: "the plan checkpoint holds; the next run goes straight to build",
	},
	"issues.rule.blocked": {
		en: "a live blocks edge from {key}, not yet settled",
		vars: { key: "key" },
	},
	"issues.rule.blockedDesign": {
		en: "blocked by {key}, delivering design {design} not yet approved",
		vars: { key: "key", design: "name" },
	},
	"issues.rule.blockedLanded": {
		en: "blocked by {key}, landed but not yet passed by a judge",
		vars: { key: "key" },
	},
	"issues.rule.criteriaStale": {
		en: "{n} of {total} criteria are not met by a current verdict",
		vars: { n: "count", total: "count" },
	},
	"issues.rule.designReturned": {
		en: "the design {design} was returned: a run revises and proposes it",
		vars: { design: "name" },
	},
	"issues.rule.draft": {
		en: "a draft is not work until the master takes it on",
	},
	"issues.rule.ended": {
		en: "the issue is {status}",
		vars: { status: "status" },
	},
	"issues.rule.landed": {
		en: "landed at `{status}`: the next run judges it for `awaiting_release`",
		vars: { status: "status" },
	},
	"issues.rule.landedMaster": {
		en: "landed at `{status}`: the master moves it on to `awaiting_release`",
		vars: { status: "status" },
	},
	"issues.rule.leaseHeld": {
		en: "lease held by {holder}",
		vars: { holder: "name" },
	},
	"issues.rule.leaseHeldSession": {
		en: "lease held by a run session that has not ended",
	},
	"issues.rule.needsInfo": {
		en: "parked at needs_info: asked in Needs you; the answer wakes the master",
	},
	"issues.rule.parkHeldOnPerson": {
		en: "parked at needs_info: waits on {who} {until}, by its decision: {why}",
		vars: { who: "name", until: "text", why: "text" },
	},
	"issues.rule.parkOnOutsider": {
		en: "parked: waits on {who}, no member of this project; the master relays",
		vars: { who: "name" },
	},
	"issues.rule.parkUnasked": {
		en: "parked at needs_info: nobody has been asked yet",
	},
	"issues.standing.act.askOrRecord": {
		en: "ask the person, or record whom it waits on and until when",
	},
	"issues.rule.noApproval": {
		en: "its work merged; the project releases without an approval",
	},
	"issues.rule.noHolder": { en: "in_progress with no live lease, job or run" },
	"issues.rule.noNote": {
		en: "no release note yet: the master writes it next pass",
	},
	"issues.rule.parked": {
		en: "a run parked it on_hold: {why}",
		vars: { why: "said" },
	},
	"issues.rule.parkedAsked": {
		en: "parked on hold with a question: {why}",
		vars: { why: "said" },
	},
	"issues.rule.parkedBehind": {
		en: "parked behind {key}: {why}",
		vars: { key: "key", why: "said" },
	},
	"issues.rule.personPaused": {
		en: "a person paused it; the master resumes it",
	},
	"issues.rule.queued": { en: "a job is queued; no run session holds it yet" },
	"issues.rule.markOwed": {
		en: "change request !{n} merged at {sha}; no merged mark records it",
		vars: { n: "count", sha: "code" },
	},
	"issues.rule.releaseHeld": {
		en: "{code}: {reason}",
		vars: { code: "code", reason: "text" },
	},
	"issues.releaseHold.cause.releaseCriteriaUnearned": {
		en: "Some acceptance criteria have no passing verdict",
	},
	"issues.releaseHold.act.releaseCriteriaUnearned": {
		en: "judge its open criteria",
	},
	"issues.releaseHold.cause.releaseCriteriaHeldBack": {
		en: "Some acceptance criteria are held back",
	},
	"issues.releaseHold.act.releaseCriteriaHeldBack": {
		en: "judge its held-back criteria",
	},
	"issues.releaseHold.cause.releaseCriteriaUncorroborated": {
		en: "A passing verdict has no evidence behind it",
	},
	"issues.releaseHold.act.releaseCriteriaUncorroborated": {
		en: "back its verdicts with evidence",
	},
	"issues.releaseHold.cause.releaseCriteriaUnreadable": {
		en: "Its verdicts could not be read",
	},
	"issues.releaseHold.act.releaseCriteriaUnreadable": {
		en: "make its verdicts readable",
	},
	"issues.releaseHold.cause.releaseRuntimeUnrouted": {
		en: "Forge cannot read what this project serves",
	},
	"issues.releaseHold.act.releaseRuntimeUnrouted": {
		en: "route the project's runtime",
	},
	"issues.releaseHold.cause.releaseTargetUndeclared": {
		en: "The project has no production environment to release to",
	},
	"issues.releaseHold.act.releaseTargetUndeclared": {
		en: "declare a production environment",
	},
	"issues.releaseHold.cause.releaseGateUnreadable": {
		en: "The release gate could not be read",
	},
	"issues.releaseHold.act.releaseGateUnreadable": {
		en: "make the release gate readable",
	},
	"issues.releaseHold.cause.releaseProbesUnreadable": {
		en: "The live probes could not be read",
	},
	"issues.releaseHold.act.releaseProbesUnreadable": {
		en: "fix the live probes",
	},
	"issues.releaseHold.cause.releaseQueuedBehind": {
		en: "It is queued for a later automatic release",
	},
	"issues.releaseHold.cause.releaseShippedInOwed": {
		en: "A release cut before this reached the gate may hold it",
	},
	"issues.releaseHold.act.releaseShippedInOwed": {
		en: "record which release holds its landing, read with git",
	},
	"issues.releaseHold.cause.releaseHeldByEndedRun": {
		en: "A release that ended still claims issues at the gate",
	},
	"issues.releaseHold.act.releaseHeldByEndedRun": {
		en: "settle that release by its abort, saying what it carried",
	},
	"issues.releaseHold.act.releaseQueuedBehind": {
		en: "take it in a later release",
	},
	"issues.releaseHold.cause.releaseDraftHeld": {
		en: "Its master holds the next release cut",
	},
	"issues.releaseHold.act.releaseDraftHeld": {
		en: "lift the hold, or let its date pass",
	},
	"issues.releaseHold.cause.releaseCutoffPending": {
		en: "Waiting for the next release batch",
	},
	"issues.releaseHold.act.releaseCutoffPending": {
		en: "release it once a release trigger is met",
	},
	"issues.releaseHold.cause.releaseOutcomeIncomplete": {
		en: "Its requirement or feedback still has work landing",
	},
	"issues.releaseHold.act.releaseOutcomeIncomplete": {
		en: "release it with the rest of its outcome",
	},
	"issues.releaseHold.cause.releaseLandingNotHeld": {
		en: "Its only landing is a commit this repository does not hold",
	},
	"issues.releaseHold.act.releaseLandingNotHeld": {
		en: "land this project's half and mark it at that commit",
	},
	"issues.releaseHold.cause.releaseNoCriteria": {
		en: "It holds no acceptance criterion, so a release could not close it",
	},
	"issues.releaseHold.act.releaseNoCriteria": {
		en: "write its criteria through the criteria add after landing",
	},
	"issues.releaseHold.cause.releaseDeciderUnnamed": {
		en: "Its releases have no named approver",
	},
	"issues.releaseHold.act.releaseDeciderUnnamed": {
		en: "name a person who may approve its releases",
	},
	"issues.releaseHold.cause.releaseApprovalReturned": {
		en: "Its approver returned the release that carried it",
	},
	"issues.releaseHold.act.releaseApprovalReturned": {
		en: "answer the return, and it is asked again",
	},
	"issues.releaseHold.cause.releaseApprovalUnaskable": {
		en: "Its approval request has no commit or reading to rest on",
	},
	"issues.releaseHold.act.releaseApprovalUnaskable": {
		en: "name its landing commit, or ask by hand",
	},
	"issues.releaseHold.cause.releasePromotionRequestUnnamed": {
		en: "Its release needs its promotion request named",
	},
	"issues.releaseHold.act.releasePromotionRequestUnnamed": {
		en: "name its promotion request, then cut the release",
	},
	"issues.releaseHold.cause.releaseHeadCarriesHeld": {
		en: "What production builds already holds a held issue",
	},
	"issues.releaseHold.act.releaseHeadCarriesHeld": {
		en: "clear that issue's hold, or cut by hand naming both",
	},
	"issues.releaseHold.cause.releaseGateCheckRed": {
		en: "The declared gate check is red on the commit to deploy",
	},
	"issues.releaseHold.act.releaseGateCheckRed": {
		en: "fix the check, and it is cut again",
	},
	"issues.releaseHold.cause.releaseGateCheckPending": {
		en: "The declared gate check has not finished",
	},
	"issues.releaseHold.act.releaseGateCheckPending": {
		en: "release it once the check passes",
	},
	"issues.releaseHold.cause.releaseGateCheckSilent": {
		en: "The declared gate check has not reported",
	},
	"issues.releaseHold.act.releaseGateCheckSilent": {
		en: "run the check on this commit, or declare no gate",
	},
	"issues.releaseHold.cause.releaseGateCheckUnread": {
		en: "The declared gate check could not be read",
	},
	"issues.releaseHold.act.releaseGateCheckUnread": {
		en: "fix the source host read",
	},
	"issues.releaseHold.cause.noReleaseGate": {
		en: "This project has no release gate set",
	},
	"issues.releaseHold.act.noReleaseGate": { en: "record the landing" },
	"issues.releaseHold.cause.releaseNoActor": {
		en: "No owner",
	},
	"issues.releaseHold.act.releaseNoActor": { en: "name a project owner" },
	"issues.releaseHold.cause.releaseCutFailed": {
		en: "The automatic release attempt failed",
	},
	"issues.releaseHold.act.releaseCutFailed": { en: "fix the failed release" },
	"issues.releaseHold.cause.releaseCutRefused": {
		en: "The automatic release was refused",
	},
	"issues.releaseHold.act.releaseCutRefused": { en: "clear the refusal" },
	"issues.releaseHold.cause.releaseAbortBlocked": {
		en: "An aborted release blocks it",
	},
	"issues.releaseHold.act.releaseAbortBlocked": {
		en: "clear the blocked abort",
	},
	"issues.releaseHold.cause.releaseUnclosedQuestion": {
		en: "An open question stopped its release closing it",
	},
	"issues.releaseHold.act.releaseUnclosedQuestion": {
		en: "answer or void the question",
	},
	"issues.releaseHold.cause.releaseUnclosedRefused": {
		en: "Its release could not close it",
	},
	"issues.releaseHold.act.releaseUnclosedRefused": {
		en: "clear the refusal, then cut by hand",
	},
	"issues.releaseHold.cause.batchInFlight": {
		en: "Another release is already in flight",
	},
	"issues.releaseHold.act.batchInFlight": {
		en: "finish the release in flight",
	},
	"issues.releaseHold.cause.claimConflict": {
		en: "Another writer claimed the release first",
	},
	"issues.releaseHold.act.claimConflict": { en: "try again on the next sweep" },
	"issues.releaseHold.cause.noRunnerOnline": {
		en: "Every runner serving this project is offline",
	},
	"issues.releaseHold.act.noRunnerOnline": { en: "bring a runner online" },
	"issues.releaseHold.cause.releasePoolEmpty": {
		en: "The project has no runner bound for releases",
	},
	"issues.releaseHold.act.releasePoolEmpty": {
		en: "bind a runner to the project",
	},
	"issues.releaseHold.cause.releaseRunnerPreferenceUnmet": {
		en: "The labelled release runner is offline",
	},
	"issues.releaseHold.act.releaseRunnerPreferenceUnmet": {
		en: "bring a labelled runner online",
	},
	"issues.releaseHold.cause.releaseChangeRequestCarriesUnreleased": {
		en: "A change request carries unreleased work",
	},
	"issues.releaseHold.act.releaseChangeRequestCarriesUnreleased": {
		en: "settle the change request",
	},
	"issues.releaseHold.cause.releaseThroughChangeRequests": {
		en: "This project releases through change requests",
	},
	"issues.releaseHold.act.releaseThroughChangeRequests": {
		en: "file a change request",
	},
	"issues.releaseHold.cause.releaseDeployedOutside": {
		en: "Production is deployed outside Forge",
	},
	"issues.releaseHold.act.releaseDeployedOutside": {
		en: "record the release once it is deployed",
	},
	"issues.releaseHold.cause.releaseRecordMissing": {
		en: "The release record is missing",
	},
	"issues.releaseHold.act.releaseRecordMissing": {
		en: "write the release record",
	},
	"issues.releaseHold.cause.releaseRosterEmpty": {
		en: "The release has nothing ready in it",
	},
	"issues.releaseHold.act.releaseRosterEmpty": { en: "land work to release" },
	"issues.releaseHold.cause.releaseRosterOversize": {
		en: "Too many issues for one release",
	},
	"issues.releaseHold.act.releaseRosterOversize": { en: "split the release" },
	"issues.releaseHold.cause.releaseVersionUndecided": {
		en: "The release version is not decided",
	},
	"issues.releaseHold.act.releaseVersionUndecided": {
		en: "decide the version",
	},
	"issues.releaseHold.cause.releaseWorkUnmerged": {
		en: "Its work is not merged yet",
	},
	"issues.releaseHold.act.releaseWorkUnmerged": { en: "merge its work" },
	"issues.releaseHold.cause.humanFallback": {
		en: "The automatic release was refused",
	},
	"issues.releaseHold.act.humanFallback": { en: "clear the refusal" },
	"issues.releaseHold.cause.agentFallback": {
		en: "The automatic release is waiting",
	},
	"issues.releaseHold.act.agentFallback": { en: "release it on a later sweep" },
	"issues.rule.releaseRunning": { en: "a release run holds it" },
	"issues.rule.reopen": {
		en: "sent back with a reason; a master takes it again",
	},
	"issues.rule.reopenBy": {
		en: "sent back by {source}; a master takes it again",
		vars: { source: "name" },
	},
	"issues.rule.runAsked": {
		en: "a run asked a question only a person can answer",
	},
	"issues.rule.withheld": {
		en: "{code}: {detail} No master is handed it until then.",
		vars: { code: "code", detail: "text" },
	},
	"issues.standing.act.answer": { en: "answer a question" },
	"issues.standing.act.answerOther": { en: "answer the other question" },
	"issues.standing.act.approveContract": { en: "approve a contract version" },
	"issues.standing.act.approveOnReleases": {
		en: "Approve release on Releases",
	},
	"issues.standing.act.buildNext": { en: "build next" },
	"issues.standing.act.decidePattern": {
		en: "approve or return the new pattern",
	},
	"issues.standing.act.cameBack": { en: "came back" },
	"issues.standing.act.decide": { en: "make a decision" },
	"issues.standing.act.declarePolicy": { en: "declare the policy" },
	"issues.standing.act.declarePolicyState": { en: "declare its policy state" },
	"issues.standing.act.designApproval": { en: "design approval" },
	"issues.standing.act.dispatch": { en: "dispatch a run" },
	"issues.standing.act.dropped": { en: "dropped" },
	"issues.standing.act.judgeAgain": { en: "judge it again" },
	"issues.standing.act.landedClaim": {
		en: "landed · claim it and judge what landed",
	},
	"issues.standing.act.landedWaitsJudge": { en: "landed, waits on a judge" },
	"issues.standing.act.moveOn": { en: "move it on" },
	"issues.standing.act.moveOnRefused": {
		en: "move it on: {code}",
		vars: { code: "code" },
	},
	"issues.standing.act.needsPerson": { en: "needs a person" },
	"issues.standing.act.nextRelease": { en: "next release" },
	"issues.standing.act.noLiveRun": { en: "in progress with no live run" },
	"issues.standing.act.notStarted": { en: "not started" },
	"issues.standing.act.paused": { en: "paused" },
	"issues.standing.act.readAnswer": { en: "read the answer" },
	"issues.standing.act.readAnswerBack": { en: "read the answer back" },
	"issues.standing.act.recordVerdictsAtLanding": {
		en: "record its verdicts at the landing",
	},
	"issues.standing.act.rerun": { en: "re-run after reopen" },
	"issues.standing.act.resume": { en: "resume it" },
	"issues.standing.act.resumeOnce": {
		en: "resume once: {why}",
		vars: { why: "said" },
	},
	"issues.standing.act.reviseDesign": {
		en: "revise the returned design {design}",
		vars: { design: "name" },
	},
	"issues.standing.act.running": { en: "running" },
	"issues.standing.act.shipped": { en: "shipped" },
	"issues.standing.act.step": { en: "{step}", vars: { step: "step" } },
	"issues.standing.act.stepFor": {
		en: "{step} · {n} min",
		vars: { step: "step", n: "count" },
	},
	"issues.standing.act.supply": { en: "supply what it asks for" },
	"issues.standing.act.takeOnOrDrop": { en: "take on or drop" },
	"issues.standing.act.waitOn": { en: "wait on {key}", vars: { key: "key" } },
	"issues.standing.act.working": { en: "working" },
	"issues.standing.who.answer": { en: "An answer" },
	"issues.standing.who.contractProvider": { en: "The contract provider" },
	"issues.standing.who.decision": { en: "A decision" },
	"issues.standing.who.nextRun": { en: "Next run" },
	"issues.standing.who.noHolder": { en: "No holder" },
	"issues.standing.who.patternReviewer": { en: "A pattern reviewer" },
	"issues.standing.who.queuedRun": { en: "Queued run" },
	"issues.standing.who.release": { en: "Release" },
	"issues.standing.who.run": { en: "Run" },
	"issues.standing.who.supply": { en: "A resource" },
	"issues.standing.act.markMerged": {
		en: "mark merged !{n} at {sha}",
		vars: { n: "count", sha: "code" },
	},
	"releases.effect.split": {
		en: "Cuts the oldest {limit}; {left} wait",
		vars: { limit: "count", left: "said" },
	},
	"releases.effect.splitOthers": { en: "the others" },
	"releases.effect.splitRest": { en: "the other {n}", vars: { n: "count" } },
	"requirements.history.text.accepted": {
		en: "Accepted r{r}",
		vars: { r: "count" },
	},
	"requirements.history.text.acceptedSuggestion": {
		en: "Accepted {what}",
		vars: { what: "said" },
	},
	"requirements.history.text.acceptedSuggestionWhy": {
		en: "Accepted {what}: {rest}",
		vars: { what: "said", rest: "text" },
	},
	"requirements.history.text.acceptedWhy": {
		en: "Accepted r{r}: {rest}",
		vars: { r: "count", rest: "text" },
	},
	"requirements.history.text.agreed": {
		en: "Agreed r{r}",
		vars: { r: "count" },
	},
	"requirements.history.text.agreedWhy": {
		en: "Agreed r{r}: {rest}",
		vars: { r: "count", rest: "text" },
	},
	"requirements.history.text.deferred": {
		en: "Deferred out of the current release: {rest}",
		vars: { rest: "text" },
	},
	"requirements.history.text.deferredFor": {
		en: "Deferred out of the current release (for {phase}): {rest}",
		vars: { phase: "name", rest: "text" },
	},
	"requirements.history.text.deliveryAccepted": { en: "Accepted the delivery" },
	"requirements.history.text.deliveryAcceptedWhy": {
		en: "Accepted the delivery: {rest}",
		vars: { rest: "text" },
	},
	"requirements.history.text.dropped": {
		en: "Dropped: {rest}",
		vars: { rest: "text" },
	},
	"requirements.history.text.refused": {
		en: "Refused by its value check: {rest}",
		vars: { rest: "text" },
	},
	"requirements.history.text.kept": {
		en: "Kept after its value check refused it: {rest}",
		vars: { rest: "text" },
	},
	"requirements.history.text.deliveryStarted": {
		en: "Moved into delivery{rest}",
		vars: { rest: "text" },
	},
	"requirements.history.text.markedDelivered": {
		en: "Marked delivered{rest}",
		vars: { rest: "text" },
	},
	"requirements.history.text.acceptedByDecision": {
		en: "Accepted by decision, waiving {items}: {rest}",
		vars: { items: "text", rest: "text" },
	},
	"requirements.history.text.pictureDrawn": {
		en: "Drew the picture of r{r}, a rough sketch: {rest}",
		vars: { r: "count", rest: "text" },
	},
	"requirements.history.text.pictureReplaced": {
		en: "Replaced the picture of r{r}, a rough sketch: {rest}",
		vars: { r: "count", rest: "text" },
	},
	"requirements.history.text.proposed": {
		en: "Proposed r{r}",
		vars: { r: "count" },
	},
	"requirements.history.text.withdrawn": {
		en: "Withdrew r{r}: {rest}",
		vars: { r: "count", rest: "text" },
	},
	"requirements.history.text.rejectedSuggestion": {
		en: "Rejected {what}",
		vars: { what: "said" },
	},
	"requirements.history.text.rejectedSuggestionWhy": {
		en: "Rejected {what}: {rest}",
		vars: { what: "said", rest: "text" },
	},
	"requirements.history.text.followedPinOnly": {
		en: "Forge followed {rest} (pin-only)",
		vars: { rest: "text" },
	},
	"requirements.history.text.repinned": {
		en: "Re-pinned r{r} onto the approved designs",
		vars: { r: "count" },
	},
	"requirements.history.text.repinnedWhy": {
		en: "Re-pinned r{r} onto the approved designs: {rest}",
		vars: { r: "count", rest: "text" },
	},
	"requirements.history.text.returned": {
		en: "Returned r{r}: {rest}",
		vars: { r: "count", rest: "text" },
	},
	"requirements.history.text.suggested": {
		en: "Suggested {what}",
		vars: { what: "said" },
	},
	"requirements.history.text.undeferred": { en: "Undeferred" },
	"requirements.history.text.undeferredWhy": {
		en: "Undeferred: {rest}",
		vars: { rest: "text" },
	},
	"requirements.history.text.wrote": {
		en: "Wrote r{r}: {rest}",
		vars: { r: "count", rest: "text" },
	},
	"requirements.history.text.wroteSuggested": {
		en: "Wrote r{r} (an accepted suggestion): {rest}",
		vars: { r: "count", rest: "text" },
	},
	"requirements.history.text.wroteBare": {
		en: "Wrote r{r}",
		vars: { r: "count" },
	},
	"requirements.history.text.wroteSuggestedBare": {
		en: "Wrote r{r} (an accepted suggestion)",
		vars: { r: "count" },
	},
	"requirements.history.what.breakdown": { en: "a breakdown" },
	"requirements.history.what.change": { en: "a change" },
	"requirements.history.what.duplicate": { en: "a duplicate" },
	"requirements.history.what.readiness": { en: "a readiness check" },
	"requirements.history.what.requirement_draft": { en: "a requirement draft" },
	"requirements.history.what.revision_diff": { en: "a revision" },
	"requirements.history.what.triage": { en: "a triage" },
	"requirements.history.who.agent": { en: "An agent" },
	"requirements.history.who.assistant": { en: "BA assistant" },
	"requirements.history.who.signer": { en: "A signer" },
	"requirements.history.who.someone": { en: "Someone" },
	"standing.act.acceptR": { en: "accept r{r}", vars: { r: "count" } },
	"standing.act.acceptRevisionN": {
		en: "accept revision {r} of {req}",
		vars: { r: "count", req: "key" },
	},
	"standing.act.acceptRevisionOf": {
		en: "accept the revision of {req}",
		vars: { req: "key" },
	},
	"standing.act.agreeR": { en: "agree r{r}", vars: { r: "count" } },
	"standing.act.answerReturn": { en: "answer the return" },
	"standing.act.approve": { en: "approve" },
	"standing.act.approveCarrierRelease": {
		en: "Approve the release that carries it",
	},
	"standing.act.approveDesign": {
		en: "approve design {what}",
		vars: { what: "name" },
	},
	"standing.act.judgeReleaseOn": {
		en: "judge {v} on {environment}",
		vars: { v: "version", environment: "name" },
	},
	"standing.act.addSkippedRoute": {
		en: "add what the skips on {v} name missing",
		vars: { v: "version" },
	},
	"standing.act.nextAttempt": {
		en: "take the next production act on {v}",
		vars: { v: "version" },
	},
	"standing.act.reviewAndPromote": {
		en: "review {v} and promote it to production",
		vars: { v: "version" },
	},
	"standing.act.approveOrReturn": {
		en: "approve or return {v}",
		vars: { v: "version" },
	},
	"standing.act.approveDraftOrReturn": {
		en: "approve or return the release",
	},
	"standing.act.approveReleaseV": {
		en: "Approve release {v}",
		vars: { v: "version" },
	},
	"standing.act.askApproval": { en: "ask for approval" },
	"standing.act.mergeInOrder": { en: "merge the requests in order" },
	"standing.act.beAccepted": { en: "be accepted" },
	"standing.act.beAgreedDelivered": { en: "be agreed and delivered" },
	"standing.act.beDelivered": { en: "be delivered" },
	"standing.act.beResolved": { en: "be resolved" },
	"standing.act.breakDown": { en: "break down" },
	"standing.act.heldByDecision": {
		en: "held by a decision {until}; then {act}",
		vars: { until: "text", act: "said" },
	},
	"standing.heldByDecision": {
		en: "held by a decision {until}",
		vars: { until: "text" },
	},
	"standing.act.startDelivery": { en: "move it into delivery" },
	"standing.act.markDelivered": { en: "mark it delivered" },
	"standing.act.moveByRule": {
		en: "{move} by rule on its next sweep",
		vars: { move: "said" },
	},
	"standing.act.acceptByRule": { en: "accept it" },
	"standing.act.acceptShipped": { en: "accept it on the shipped capability" },
	"standing.act.judgeShipped": {
		en: "judge {criteria} on the running build",
		vars: { criteria: "name" },
	},
	"standing.act.breakDownFailing": {
		en: "break down {criteria}, failing on the running build",
		vars: { criteria: "name" },
	},
	"standing.act.breakDownBy": {
		en: "break down now; {when}",
		vars: { when: "said" },
	},
	"standing.act.bringIssueToGate": { en: "bring an issue to the release gate" },
	"standing.act.check": {
		en: "check {criteria} against the matrix; {when}",
		vars: { criteria: "name", when: "said" },
	},
	"standing.act.checkCouldNotRun": { en: "a check could not run" },
	"standing.act.confirmAnswer": { en: "Confirm the answer" },
	"standing.act.cut": {
		en: "cut {v}{more}",
		vars: { v: "version", more: "said?" },
	},
	"standing.act.cutCarrierRelease": {
		en: "cut the release that carries {what}",
		vars: { what: "said" },
	},
	"standing.act.cutThenApprove": {
		en: "cut {v}, then approve it",
		vars: { v: "version" },
	},
	"standing.act.cutWaiting": { en: "cut the issues that are waiting" },
	"standing.act.declareProbe": { en: "declare a source probe on production" },
	"standing.act.declareCarried": {
		en: "say what carries {v} outside Forge, or nothing",
		vars: { v: "version" },
	},
	"standing.act.declareTarget": { en: "declare where releases land" },
	"standing.act.recordLanding": { en: "record the landing" },
	"standing.act.deployMissingSite": {
		en: "deploy {sites} and record it live",
		vars: { sites: "text" },
	},
	"standing.act.recordResidue": {
		en: "record its unclosed work on {v}",
		vars: { v: "version" },
	},
	"standing.act.recordResidueEach": {
		en: "record each unclosed issue on its own release ({versions})",
		vars: { versions: "text" },
	},
	"standing.act.settleResidueRefusal": {
		en: "settle what refused each close ({refused})",
		vars: { refused: "text" },
	},
	"standing.act.recordRelease": { en: "record the release production serves" },
	"standing.act.markRosterMerged": { en: "mark its issues merged" },
	"standing.act.deploying": { en: "deploying" },
	"standing.act.confirmProdDeploy": {
		en: "confirm the production deploy of {v}",
		vars: { v: "version" },
	},
	"standing.act.finishDraft": { en: "finish draft" },
	"standing.act.fixFailing": {
		en: "fix {criteria}, failing on {issues}",
		vars: { criteria: "name", issues: "name" },
	},
	"standing.act.fixSchedule": { en: "fix a failing schedule" },
	"standing.act.judgeAfterRelease": {
		en: "judge them on the release once it ships",
	},
	"standing.act.judgeCriteria": { en: "judge the criteria still owed" },
	"standing.act.judgeOn": {
		en: "judge {criteria} on {issues}",
		vars: { criteria: "name", issues: "name" },
	},
	"standing.act.uncounted": {
		en: "{criteria} count on no build: {why}",
		vars: { criteria: "name", why: "text" },
	},
	"standing.act.judgeOnRelease": {
		en: "judge {criteria} at the requirement on release {version}",
		vars: { criteria: "name", version: "version" },
	},
	"standing.act.judgeOnReleaseOn": {
		en: "judge {criteria} on {issues} on release {version}",
		vars: {
			criteria: "name",
			issues: "name",
			version: "version",
		},
	},
	"standing.act.labelRunner": { en: "label a runner for releases" },
	"standing.act.addCriteria": { en: "add criteria{on}", vars: { on: "said?" } },
	"standing.act.markMerge": { en: "mark the merge{on}", vars: { on: "said?" } },
	"standing.act.noHolder": {
		en: "{act}: nobody holds {perm}; grant it in Settings",
		vars: { act: "said", perm: "permission" },
	},
	"standing.act.pairRunner": { en: "pair a runner" },
	"standing.act.productionReadable": { en: "give production a way to be read" },
	"standing.act.promoteDraft": { en: "promote 1 draft issue" },
	"standing.act.promoteDrafts": {
		en: "promote {n} draft issues",
		vars: { n: "count" },
	},
	"standing.act.proposeDesign": {
		en: "propose design {what}",
		vars: { what: "name" },
	},
	"standing.act.proposeOrDrop": {
		en: "propose or drop r{r}",
		vars: { r: "count" },
	},
	"standing.act.proposeR": { en: "propose r{r}", vars: { r: "count" } },
	"standing.act.proposeRevisionN": {
		en: "propose revision {r} of {req}",
		vars: { r: "count", req: "key" },
	},
	"standing.act.proposeRevisionOf": {
		en: "propose the revision of {req}",
		vars: { req: "key" },
	},
	"standing.act.queuedBehind": {
		en: "queued behind {v}",
		vars: { v: "version" },
	},
	"standing.act.releaseByHand": {
		en: "release {what} by hand and close it",
		vars: { what: "said" },
	},
	"standing.act.releaseItByHand": { en: "release it by hand and close it" },
	"standing.act.releaseRunning": { en: "a release is running" },
	"standing.act.replan": {
		en: "re-plan {issues}",
		vars: { issues: "name" },
	},
	"standing.act.retie": {
		en: "tie {issues} to the current wording of {criteria}, then judge it",
		vars: { criteria: "name", issues: "name" },
	},
	"standing.act.reviewBreakdown": { en: "review the breakdown" },
	"standing.act.reviseReturned": {
		en: "revise returned r{r}",
		vars: { r: "count" },
	},
	"standing.act.reviseThenProposeOrDrop": {
		en: "revise returned r{r}, then propose or drop it",
		vars: { r: "count" },
	},
	"standing.act.runnerOnline": { en: "bring a runner online" },
	"standing.act.running": {
		en: "Running {a} of {b}",
		vars: { a: "count", b: "count" },
	},
	"standing.act.ship": { en: "ship" },
	"standing.act.shippedOf": {
		en: "Shipped {a} of {b}",
		vars: { a: "count", b: "count" },
	},
	"standing.act.splitRelease": {
		en: "split this release into smaller releases",
	},
	"standing.act.starting": { en: "starting" },
	"standing.act.releaseJobDispatched": {
		en: "release job dispatched since {since}, no session yet",
		vars: { since: "instant" },
	},
	"standing.act.releaseJobEnded": {
		en: "release job ended {status} at {since}",
		vars: { status: "code", since: "instant" },
	},
	"standing.act.releaseJobHeld": {
		en: "release job held since {since}",
		vars: { since: "instant" },
	},
	"standing.act.releaseJobNone": { en: "no release job queued" },
	"standing.act.releaseJobQueued": {
		en: "waiting for a free slot since {since}",
		vars: { since: "instant" },
	},
	"standing.act.releaseJobQueuedOnBox": {
		en: "since {since}, {position} of {queued} on {box}, {inUse}/{max} panes held (max_job_panes)",
		vars: {
			since: "instant",
			box: "name",
			inUse: "count",
			max: "count",
			position: "count",
			queued: "count",
		},
	},
	"standing.act.releaseJobWorking": {
		en: "release job working since {since}",
		vars: { since: "instant" },
	},
	"standing.act.takeOverSchedule": {
		en: "take over a schedule whose owner is gone",
	},
	"standing.act.takeNext": {
		en: "take {issues} next",
		vars: { issues: "name" },
	},
	"standing.act.onIssue": {
		en: "{act} on {issue}",
		vars: { act: "said", issue: "name" },
	},
	"standing.act.onRelease": {
		en: "{act} on release {v}",
		vars: { act: "said", v: "version" },
	},
	"standing.act.forIssue": {
		en: "for {issue}",
		vars: { issue: "name" },
	},
	"standing.act.trace": {
		en: "trace {criteria}, or record why it is undelivered (POST /api/projects/:id/requirements/:req/comments, intent decision)",
		vars: { criteria: "name" },
	},
	"standing.act.readLiveBuild": {
		en: "read whether the live build holds the verdicts on {criteria}",
		vars: { criteria: "name" },
	},
	"standing.who.liveBuildRead": { en: "Live build read" },
	"standing.act.fileOrRevise": {
		en: "file an issue for {criteria}, or revise the requirement",
		vars: { criteria: "name" },
	},
	"standing.act.triage": { en: "triage {what}", vars: { what: "name" } },
	"standing.act.triageAgain": { en: "triage it again" },
	"standing.act.triageIt": { en: "triage it" },
	"standing.act.answerClarification": { en: "answer the clarification" },
	"standing.act.triageMany": {
		en: "triage {n} feedback items",
		vars: { n: "count" },
	},
	"standing.act.updateToContract": {
		en: "Update to the current version of {contract} ({v})",
		vars: { contract: "name", v: "version" },
	},
	"standing.act.updateToDesign": {
		en: "Update to the approved design: {design}",
		vars: { design: "name" },
	},
	"standing.act.reviseForDesign": {
		en: "revise {codes} for {design}: {steps}",
		vars: { codes: "key", design: "name", steps: "name" },
	},
	"standing.act.reviewSuggestedRevision": {
		en: "review the suggested revision",
	},
	"standing.act.answerSteward": {
		en: "answer the steward's question",
	},
	"standing.act.answerQuestion": { en: "answer a question" },
	"standing.act.answerDeliveryQuestion": { en: "answer its question" },
	"standing.act.answerDeliveryQuestions": {
		en: "answer {n} questions",
		vars: { n: "count" },
	},
	"standing.act.finishDeliveryCheck": { en: "finish its check" },
	"standing.act.retryDeliveryCheck": {
		en: "try its check again from {at}",
		vars: { at: "instant" },
	},
	"standing.act.verdictsNotReread": { en: "verdicts not re-read" },
	"standing.act.verifyFix": { en: "verify the fix" },
	"standing.act.writeRevision": { en: "write a revision" },
	"standing.act.verifyFixIn": {
		en: "verify the fix shipped in {v}",
		vars: { v: "version" },
	},
	"standing.act.sayIfGone": { en: "say whether the problem is gone" },
	"standing.act.tellShippedIn": {
		en: "tell {who} that it shipped in {v}",
		vars: { who: "name", v: "version" },
	},
	"standing.act.tellShipped": {
		en: "tell {who} that it shipped",
		vars: { who: "name" },
	},
	"standing.act.verifying": { en: "verifying" },
	"standing.act.writeReleaseNote": {
		en: "write the release note{on}",
		vars: { on: "said?" },
	},
	"standing.due": { en: "latest {date}", vars: { date: "date" } },
	"standing.effect.follow": {
		en: "Follows {names} from now on; wording and criteria stay.",
		vars: { names: "saidSeries" },
	},
	"standing.gate.afterRelease": {
		en: "{owes}; judged after this release",
		vars: { owes: "saidList" },
	},
	"standing.gate.claimed": {
		en: "{subject} {verb} not at the gate, or held elsewhere.",
		vars: { subject: "said", verb: "agreement" },
	},
	"standing.gate.empty": { en: "Nothing waiting" },
	"standing.gate.heldBack": {
		en: "{owes}; {they} held back until {their} criteria are earned",
		vars: { owes: "saidList", they: "agreement", their: "agreement" },
	},
	"standing.gate.nearGate": {
		en: "{n} {issues} {verb} at {their} test step",
		vars: {
			n: "count",
			issues: "agreement",
			verb: "agreement",
			their: "agreement",
		},
	},
	"standing.gate.noGate": {
		en: "Landing on the working branch is this project's delivery.",
	},
	"standing.gate.noRunner": { en: "None paired" },
	"standing.gate.noRunnerOnline": {
		en: "None online",
	},
	"standing.gate.noteMissing": {
		en: "{subject} {verb} no release note.",
		vars: { subject: "said", verb: "agreement" },
	},
	"standing.gate.nowhere": {
		en: "Production target undeclared",
	},
	"standing.gate.on": { en: " on {subject}", vars: { subject: "said" } },
	"standing.gate.oversize": {
		en: "{n} {issues} {verb} waiting; one release carries at most {limit}.",
		vars: {
			n: "count",
			issues: "agreement",
			verb: "agreement",
			limit: "count",
		},
	},
	"standing.gate.oversizeUncounted": {
		en: "More issues wait; one release carries at most {limit}.",
		vars: { limit: "count" },
	},
	"standing.gate.owes": {
		en: "{key} owes {word} {list}",
		vars: { key: "key", word: "agreement", list: "text" },
	},
	"standing.gate.preference": {
		en: "The pool takes the release",
	},
	"standing.gate.running": {
		en: "Another release is already running for this project.",
	},
	"standing.gate.subject.atGate": { en: "Issues at the gate" },
	"standing.gate.subject.count": {
		en: "{n} {issues}",
		vars: { n: "count", issues: "agreement" },
	},
	"standing.gate.subject.keys": { en: "{keys}", vars: { keys: "key" } },
	"standing.gate.subject.more": {
		en: "{keys} and {n} more",
		vars: { keys: "key", n: "count" },
	},
	"standing.gate.subject.some": { en: "Some issues" },
	"standing.gate.versionUndecided": {
		en: "Attempt {n} of {v} named no carrier.",
		vars: { v: "version", n: "count" },
	},
	"standing.gate.title.afterRelease": { en: "Judged after release" },
	"standing.gate.title.claimed": { en: "Issues already claimed" },
	"standing.gate.title.empty": { en: "Gate empty" },
	"standing.gate.title.heldBack": { en: "Some issues held back" },
	"standing.gate.title.noGate": { en: "No production" },
	"standing.gate.title.noRunner": { en: "No runner" },
	"standing.gate.title.noRunnerOnline": { en: "Runners offline" },
	"standing.gate.title.noteMissing": { en: "Release note missing" },
	"standing.gate.title.nowhere": { en: "Nowhere to land" },
	"standing.gate.title.oversize": { en: "Too many issues" },
	"standing.gate.title.versionUndecided": { en: "Version undecided" },
	"standing.gate.title.preference": { en: "Preferred runner missing" },
	"standing.gate.title.running": { en: "A release is running" },
	"standing.gate.title.uncorroborated": { en: "Verdicts not re-read" },
	"standing.gate.title.unearned": { en: "Criteria still owed" },
	"standing.gate.title.unevaluated": { en: "A check could not run" },
	"standing.gate.title.unmerged": { en: "Work not marked merged" },
	"standing.gate.title.unprovable": { en: "Production cannot be proved" },
	"standing.gate.title.unreadable": { en: "Production cannot be read" },
	"standing.gate.uncorroborated": {
		en: "{subject} {verb} a verdict production cannot re-read.",
		vars: { subject: "said", verb: "agreement" },
	},
	"standing.gate.unearned": {
		en: "{owes}",
		vars: { owes: "saidList" },
	},
	"standing.gate.unevaluated": {
		en: "The {check} check could not run; reasons may be missing.",
		vars: { check: "code" },
	},
	"standing.gate.unmerged": {
		en: "{subject} {verb} no merge mark.",
		vars: { subject: "said", verb: "agreement" },
	},
	"standing.gate.unprovable": {
		en: "Production declares no source-commit probe: an admin adds one.",
	},
	"standing.gate.unreadable": {
		en: "Production runtime unrouted",
	},
	"standing.more": { en: " and {n} more", vars: { n: "count" } },
	"standing.overdueSince": {
		en: "overdue since {date}",
		vars: { date: "date" },
	},
	"standing.risk.apiRemoved": {
		en: "{ref} is removed: callers still using it are refused",
		vars: { ref: "name" },
	},
	"standing.risk.dataChanged": {
		en: "{ref} changes shape: old rows are read by the new shape",
		vars: { ref: "name" },
	},
	"standing.risk.dataRemoved": {
		en: "{ref} is removed together with its data",
		vars: { ref: "name" },
	},
	"standing.who.baOrOwner": { en: "BA or owner" },
	"standing.who.owner": { en: "The owner" },
	"standing.who.currentRevision": { en: "The current revision" },
	"standing.who.holderOf": {
		en: "{perm}",
		vars: { perm: "role" },
	},
	"standing.who.independentJudge": { en: "Independent judge" },
	"standing.who.issues": { en: "Issues" },
	"standing.who.itsAuthor": { en: "Its author" },
	"standing.who.itsRoot": { en: "Its root {root}", vars: { root: "key" } },
	"standing.who.linkedIssue": { en: "The linked issue" },
	"standing.who.linkedWork": { en: "The linked work" },
	"standing.who.master": { en: "Master" },
	"standing.who.forge": { en: "Forge" },
	"standing.who.steward": { en: "Steward" },
	"standing.who.runnerOwner": { en: "The runner's owner" },
	"standing.who.projectAdmin": { en: "A project admin" },
	"standing.who.newRequirement": { en: "The new requirement" },
	"standing.who.nobody": { en: "Nobody" },
	"standing.who.projectMaster": { en: "The project's master" },
	"standing.who.releaseGate": { en: "Release gate" },
	"standing.who.releaseRun": { en: "Release run" },
	"standing.who.revisionProposal": { en: "The revision proposal" },
	"standing.who.scheduleOwner": { en: "The schedule owner" },
	"standing.who.you": { en: "You" },
	"issues.blocker.otherQuestionUnnamed": {
		en: "Its question was answered; another is still open.",
	},
	"issues.rule.noWriter": {
		en: "{rule}; no person holds {perm}",
		vars: { rule: "said", perm: "permission" },
	},
	"issues.rule.noReason": { en: "the run named no reason" },
	"issues.rule.answered": {
		en: "{reason} {who}",
		vars: { reason: "said", who: "said" },
	},
	"runs.rule.withRef": {
		en: "{rule} ({ref})",
		vars: { rule: "said", ref: "said" },
	},
	"runs.rule.lockNoHolder": {
		en: "deploy refused at {at}: {environment} is locked, its holder unreadable",
		vars: { environment: "name", at: "instant" },
	},
	"runs.rule.lockUnnamedSubject": { en: "an unnamed subject" },
	"runs.rule.lockSince": { en: " since {at}", vars: { at: "instant" } },
	"runs.rule.lockUntilExpiry": {
		en: "until that deploy ends or its hold expires at {at}",
		vars: { at: "instant" },
	},
	"runs.rule.lockUntilEnds": { en: "until that deploy ends" },
	"runs.act.answerQuestion": { en: "answer the question" },
	"runs.ref.question": {
		en: "question {id} (blocker_kind human)",
		vars: { id: "key" },
	},
	"runs.ref.questionOn": {
		en: "question {id} on {key} (blocker_kind human)",
		vars: { id: "key", key: "key" },
	},
	"runs.rule.question": {
		en: "an open question with blocker_kind human: only a person can answer it",
	},
	"runs.ref.approval": {
		en: "release_approvals: no decision (RELEASE_AWAITING_APPROVAL)",
	},
	"runs.rule.approval": {
		en: "the release waits on approval by a holder of releases.approve",
	},
	"runs.act.resumeRun": { en: "resume the run" },
	"runs.ref.pauseReason": {
		en: "pauseReason {reason}",
		vars: { reason: "code" },
	},
	"runs.ref.pausedByPerson": { en: "paused by a person" },
	"runs.rule.personPause": {
		en: "the run is paused, and only a person resumes this pause",
	},
	"runs.rule.pausedBy": {
		en: "paused ({reason}); the {resumer} resumes it, no deadline recorded",
		vars: { reason: "code", resumer: "code" },
	},
	"runs.act.resumeJob": { en: "resume the job" },
	"runs.ref.jobHeld": { en: "job held: {reason}", vars: { reason: "code" } },
	"runs.rule.jobHeld": {
		en: "the job is held ({reason}), a hold that does not resume itself",
		vars: { reason: "code" },
	},
	"runs.act.bindCheckout": { en: "bind a checkout on the box" },
	"runs.ref.checkoutUnbound": {
		en: "pipeline health reads checkout_unbound (POOL_CHECKOUT_UNBOUND)",
	},
	"runs.rule.checkoutUnbound": {
		en: "no box has a checkout: `forge-runner bind <slug> --path <dir>` on one",
	},
	"runs.act.answerDialog": {
		en: 'answer the dialog on {pane}: "{text}"',
		vars: { pane: "said", text: "text" },
	},
	"runs.act.itsMasterPane": { en: "its master pane" },
	"runs.ref.masterDialog": {
		en: "master session {id} metadata.paneDialog",
		vars: { id: "key" },
	},
	"runs.rule.masterDialog": {
		en: "the master pane waits on a dialog a person answers",
	},
	"runs.act.answerRun": { en: "answer the run" },
	"runs.ref.ledgerBlocked": {
		en: "run ledger: work blocked, blockerKind human",
	},
	"runs.rule.ledgerBlocked": {
		en: "the box reports the run blocked on a person",
	},
	"runs.ref.issueAt": {
		en: "{key} at {status}",
		vars: { key: "key", status: "status" },
	},
	"runs.rule.noTransition": {
		en: " (no kernel transition records when it moved there)",
	},
	"runs.gate.issueBusy": { en: "another session or job is live on this issue" },
	"runs.gate.contractWait": {
		en: "CONTRACT_WAIT_UNSETTLED: waits on a contract version not yet approved",
	},
	"runs.gate.patternReview": {
		en: "PATTERN_REVIEW_PENDING: a new pattern waits on a patterns.approve holder",
	},
	"runs.gate.runnerStale": {
		en: "no box serving this project has beaten recently",
	},
	"runs.gate.runnerTooOld": {
		en: "no box serving this project runs a build that can take it",
	},
	"runs.gate.needsPlatform": {
		en: "waits for a {platform} device to come online",
		vars: { platform: "name" },
	},
	"runs.gate.needsCapabilities": {
		en: "waits for a device with the declared capabilities to come online",
	},
	"runs.gate.onlyReservedBoxes": {
		en: "waits for a device not reserved for platform-only work to come online",
	},
	"runs.gate.tokenCannotReach": {
		en: "no box's credential reaches this project: dispatch takes it once one does",
	},
	"runs.rule.heldRetry": {
		en: "held {reason}: the release sweep retries it once jobs.retry_after_at has passed",
		vars: { reason: "code" },
	},
	"runs.rule.heldClears": {
		en: "held {reason}: it re-queues when its condition clears, which has no deadline",
		vars: { reason: "code" },
	},
	"runs.rule.retryCooldown": {
		en: "jobs.retry_after_at is in the future: dispatch skips the job until then",
	},
	"runs.rule.dispatchGate": {
		en: "pipeline health reads {gate}: {why}",
		vars: { gate: "code", why: "said" },
	},
	"runs.rule.deviceWait": {
		en: "{why}; starts when one is up",
		vars: { why: "said" },
	},
	"runs.ref.jobHeldDevice": {
		en: "job held: {why}",
		vars: { why: "said" },
	},
	"runs.rule.jobHeldDevice": {
		en: "held, {why}",
		vars: { why: "said" },
	},
	"runs.rule.paren": { en: " ({text})", vars: { text: "text" } },
	"runs.rule.declarationRefused": {
		en: "the box declared this run and core refuses to admit it ({code}, {attempts} attempt(s), last {at}): {detail}",
		vars: { code: "code", attempts: "count", at: "instant", detail: "text" },
	},
	"runs.rule.running": { en: "running: its holder is working it" },
	"runs.rule.claimed": { en: "claimed: its holder has not started it" },
	"runs.who.machine": { en: "Machine" },
	"runs.act.noSlot": {
		en: "no free slot ({inUse} of {max} in use)",
		vars: { inUse: "count", max: "count" },
	},
	"runs.rule.noSlot": {
		en: "no free slot: {inUse} of {max} in use (masters/standing.slots)",
		vars: { inUse: "count", max: "count" },
	},
	"runs.act.dispatchIt": { en: "dispatch it" },
	"runs.act.releaseNextPane": { en: "start it on the next free job pane" },
	"runs.rule.releaseNextPane": {
		en: "a release job takes the next free pane (max_job_panes) before other jobs",
	},
	"runs.rule.stewardNextPane": {
		en: "queued: the pool starts a steward job on the next free job pane (max_job_panes); no master door starts it",
	},
	"runs.rule.queuedMaster": {
		en: "queued: the project master takes it in a pass",
	},
	"runs.rule.queuedNothing": { en: "queued: nothing is dispatched on the run" },
	"runs.rule.heldIssuesOver": {
		en: "held: every issue it holds is over; its master closes it",
	},
	"runs.act.closeRunWhenReported": {
		en: "close the run once its agent reports",
	},
	"runs.rule.lockHeld": {
		en: "deploy refused at {at}: run {run} holds {environment}",
		vars: {
			at: "instant",
			run: "key",
			environment: "name",
		},
	},
	"runs.rule.issueParked": {
		en: "the issue is parked at {status}; a person moves it{unrecorded}",
		vars: { status: "status", unrecorded: "said?" },
	},
	"runs.rule.blockedOn": {
		en: "the box reports the run blocked on {kind}{on}, which no person clears",
		vars: { kind: "code", on: "said?" },
	},
	"runs.act.actsNext": { en: "acts next" },
	"runs.rule.stuck": {
		en: "stuck ({rule}): the master acts, or a person cancels it{ended}",
		vars: { rule: "code", ended: "said?" },
	},
	"runs.rule.rootEnded": {
		en: "; its root already ended: {rule}",
		vars: { rule: "said" },
	},
	"runs.rule.finished": { en: "finished" },
	"automation.rule.failing": {
		en: "failing: its owner fixes it, pauses it or takes it over",
	},
	"automation.rule.ownerGone": {
		en: "owner gone: an admin saves it to take it over",
	},
	"automation.rule.off": { en: "off: nothing fires until it is turned on" },
	"automation.rule.nextFire": {
		en: "next fire at {at}",
		vars: { at: "instant" },
	},
	"automation.rule.noNextFire": { en: "no next fire set" },
	"automation.rule.running": { en: "running" },
	"automation.rule.fireWaitsOnNobody": {
		en: "nothing about this fire waits on a person",
	},
	"standing.keysAnd": {
		en: "{keys} and {last}",
		vars: { keys: "key", last: "key" },
	},
	"feedback.act.triageAfterSnooze": {
		en: "triage it once the snooze ends, {date}",
		vars: { date: "date" },
	},
	"feedback.rule.snoozed": {
		en: "{phase}: snoozed until {until}",
		vars: { phase: "code", until: "instant" },
	},
	"feedback.rule.masterOwes": {
		en: "{phase}: the master owes a triage; feedback.approve holders may triage first",
		vars: { phase: "code" },
	},
	"feedback.rule.noRunner": {
		en: "{phase}: no runner is bound, so a triager triages it",
		vars: { phase: "code" },
	},
	"feedback.rule.clarificationOpen": {
		en: "{phase}: clarification open, round {round}; the reporter's answer owes triage again",
		vars: { phase: "code", round: "count" },
	},
	"feedback.rule.triagerTriages": {
		en: "{phase}: a holder of feedback.approve triages it",
		vars: { phase: "code" },
	},
	"feedback.act.route": { en: "route it to work" },
	"feedback.rule.noRoute": {
		en: "triaged with no route: whoever triages it routes it",
	},
	"feedback.rule.carrierGone": {
		en: "triaged: its carrier is gone, so whoever triages it reroutes it",
	},
	"feedback.rule.carrierSpecOnly": {
		en: "triaged: only {keys}, a spec, closed; triage links or files the build",
		vars: { keys: "text" },
	},
	"feedback.rule.answered": {
		en: "resolved: answered; the reporter confirms it settled",
	},
	"feedback.rule.relay": {
		en: "resolved: no notice sent; a holder of feedback.approve tells the reporter",
	},
	"feedback.rule.verifyByRecord": {
		en: "resolved: after the window, a triager answers from what the record reads",
	},
	"feedback.rule.verifyByPerson": {
		en: "resolved: it names no criterion, so only a person can verify it",
	},
	"feedback.rule.agentConfirms": {
		en: "resolved: the reporter checks the fix, then confirms or reopens it",
	},
	"feedback.rule.shippedFailing": {
		en: "planned: {failing} failed when shipped; a release passing it resolves it",
		vars: { failing: "text" },
	},
	"feedback.rule.shippedOwed": {
		en: "resolved: {owed} shipped owed its live verdict; verified once it passes",
		vars: { owed: "text" },
	},
	"feedback.rule.shippedSettles": {
		en: "resolved: shipped or answered, so the next sweep records it verified",
	},
	"feedback.rule.verifyHeld": {
		en: "resolved: past its window, a triager answers: {why}",
		vars: { why: "text" },
	},
	"standing.who.nothing": { en: "Nothing" },
	"feedback.rule.verifiedCarrierReopened": {
		en: "verified: {carriers} reopened since; the verdict stands",
		vars: { carriers: "text" },
	},
	"feedback.rule.nothingOwed": {
		en: "{phase}: nothing is owed",
		vars: { phase: "code" },
	},
	"feedback.who.theLinkedIssue": { en: "the linked issue" },
	"feedback.rule.issuesCarry": { en: "planned: its issues carry it" },
	"feedback.rule.issueCarries": { en: "planned: its issue carries it" },
	"feedback.rule.noReleaseModel": {
		en: "planned: {issue} {waits}: no release model",
		vars: { issue: "said", waits: "agreement" },
	},
	"feedback.rule.approvalRequired": {
		en: "planned: {issue} {waits} for a release approval",
		vars: { issue: "said", waits: "agreement" },
	},
	"feedback.rule.manualCut": {
		en: "planned: {issue} {waits} for a release; {why}: admins cut",
		vars: { issue: "said", waits: "agreement", why: "text" },
	},
	"feedback.rule.masterCuts": {
		en: "planned: {issue} {waits} for a release due {date}",
		vars: { issue: "said", waits: "agreement", date: "date" },
	},
	"feedback.rule.masterCutLate": {
		en: "planned: {issue} {waits} for a release, overdue since {date}",
		vars: { issue: "said", waits: "agreement", date: "date" },
	},
	"feedback.rule.newRequirement": {
		en: "planned: a new requirement carries it",
	},
	"feedback.rule.requirementShips": {
		en: "planned: {req} stands {status}; {issues} carry it",
		vars: { req: "key", status: "text", issues: "said" },
	},
	"feedback.rule.requirementNothingShips": {
		en: "triaged: {req} stands {status} with no issue to ship; triage it again",
		vars: { req: "key", status: "text" },
	},
	"feedback.rule.acceptedNothingShips": {
		en: "triaged: {req} accepted by decision, nothing shipped; triage it again",
		vars: { req: "key" },
	},
	"standing.who.itsRootUnnamed": { en: "Its root" },
	"feedback.rule.duplicate": {
		en: "planned: the root item it duplicates carries it",
	},
	"feedback.rule.linkedWork": { en: "planned: the linked work carries it" },
	"feedback.rule.proposal": {
		en: "planned: a requirement revision proposal carries it, and a person decides it",
	},
	"feedback.rule.noProposal": {
		en: "triaged as a revision, but no revision proposal carries it yet",
	},
	"feedback.rule.acceptance": {
		en: "planned: a holder of requirements.approve accepts the proposed revision",
	},
	"feedback.rule.drafted": {
		en: "planned: its revision was returned; its author proposes it",
	},
	"feedback.rule.delivery": {
		en: "planned: its revision is current; the delivering work carries it",
	},
	"feedback.who.revision": {
		en: "{req} r{r}",
		vars: { req: "key", r: "count" },
	},
	"standing.act.acceptRevision": { en: "accept the revision" },
	"standing.act.acceptRevisionNum": {
		en: "accept revision {r}",
		vars: { r: "count" },
	},
	"standing.act.proposeRevision": { en: "propose the revision" },
	"standing.act.proposeRevisionNum": {
		en: "propose revision {r}",
		vars: { r: "count" },
	},
	"feedback.notice.noDedupUnwritten": {
		en: "triage without dedup: the item's vector is not written yet",
	},
	"releases.rule.ended": { en: "the release has ended" },
	"releases.rule.postDeployOwed": {
		en: "shipped; its record stays open: {n} post-deploy {criteria} await a live verdict",
		vars: { n: "count", criteria: "text" },
	},
	"releases.rule.partlyShipped": {
		en: "partly shipped: {sites} never went live; once it serves, record with {route}",
		vars: { sites: "text", route: "code" },
	},
	"forecast.event.transition": {
		en: "{key} moved to {status}",
		vars: { key: "key", status: "statusLabel" },
	},
	"forecast.event.filed": { en: "{key} was filed", vars: { key: "key" } },
	"forecast.event.blockerAdded": {
		en: "{key} now waits on {blocker}",
		vars: { key: "key", blocker: "key" },
	},
	"forecast.event.blockerEnded": {
		en: "{key} no longer waits on {blocker}",
		vars: { key: "key", blocker: "key" },
	},
	"forecast.event.runStarted": {
		en: "a run started on {key}",
		vars: { key: "key" },
	},
	"forecast.event.runStartedAny": { en: "a run started" },
	"forecast.event.runEnded": {
		en: "a run on {key} ended",
		vars: { key: "key" },
	},
	"forecast.event.runEndedAny": { en: "a run ended" },
	"forecast.event.none": { en: "Nothing moved" },
	"releases.refused.nothingRecorded": {
		en: "Nothing in this release was recorded as shipped, so there was nothing to close.",
	},
	"releases.refused.otherCommit": {
		en: "Production serves another commit than the one this release finished on.",
	},
	"releases.refused.providerNotLive": {
		en: "A contract this release depends on is not live at its provider.",
	},
	"releases.refused.criteriaUnearned": {
		en: "Some criteria of its issues are not proven.",
	},
	"releases.refused.finishErrored": {
		en: "Finishing the release failed with an error.",
	},
	"releases.refused.other": {
		en: "The release was refused ({code}).",
		vars: { code: "code" },
	},
	"releases.rule.gated": {
		en: "{n} {reasons} {verb} against cutting {v}",
		vars: { n: "count", reasons: "agreement", verb: "agreement", v: "version" },
	},
	"standing.act.andMore": {
		en: "{act}{more}",
		vars: { act: "said", more: "said" },
	},
	"releases.rule.queuedBehindRun": {
		en: "the release already running finishes before {v} can be cut",
		vars: { v: "version" },
	},
	"releases.rule.adminCuts": {
		en: "merged issues wait at the release gate; an admin cuts the version",
	},
	"releases.rule.masterCuts": {
		en: "merged issues wait at the release gate; the master cuts with {route}",
		vars: { route: "code" },
	},
	"releases.rule.noRequest": {
		en: "approval required, none asked: the master asks with {route}",
		vars: { route: "code" },
	},
	"releases.rule.mergedAwaitsMarks": {
		en: "every request merged; {issues} hold no merge mark yet",
		vars: { issues: "text" },
	},
	"releases.rule.acceptedMerges": {
		en: "accepted: the agent merges its {n} {requests} in order",
		vars: { n: "count", requests: "agreement" },
	},
	"releases.rule.notJudgedOn": {
		en: "Not judged on {environment}: {proven} of {total} criteria pass there",
		vars: { environment: "name", proven: "count", total: "count" },
	},
	"releases.rule.allSkipped": {
		en: "Every open criterion skipped, no route on {environment}: {missing}",
		vars: { environment: "name", missing: "text" },
	},
	"releases.rule.mergedAwaitsRecord": {
		en: "{v} is merged and approved; its production deploy record closes it",
		vars: { v: "version" },
	},
	"releases.rule.personMerges": {
		en: "accepted: a person merges its {n} {requests} on the host, in order",
		vars: { n: "count", requests: "agreement" },
	},
	"releases.rule.landedOwesProduction": {
		en: "landed on {branch}; production serves it once a release approver promotes it",
		vars: { branch: "name" },
	},
	"releases.rule.landedOwesPromotion": {
		en: "landed on {branch}; production serves it once it is promoted",
		vars: { branch: "name" },
	},
	"releases.rule.landedPromotionGiven": {
		en: "landed on {branch}; its owner gave the go to promote it",
		vars: { branch: "name" },
	},
	"releases.rule.landedServedThrough": {
		en: "landed on {branch}; production serves it through {live}",
		vars: { branch: "name", live: "version" },
	},
	"releases.rule.landedSuperseded": {
		en: "landed on {branch}; superseded by {live}, which production serves: {why}",
		vars: { branch: "name", live: "version", why: "text" },
	},
	"releases.rule.landedLive": {
		en: "landed on {branch}; declared live in production: {why}",
		vars: { branch: "name", why: "text" },
	},
	"releases.rule.heldByDecision": {
		en: "{rule}; a decision holds it {until}: {why}",
		vars: { rule: "said", until: "text", why: "text" },
	},
	"releases.rule.askOptional": {
		en: "{name} asked; the ask is optional, the master's next attempt is awaited",
		vars: { name: "name" },
	},
	"releases.rule.headHeld": {
		en: "release {v} holds this head: record its shipped work with {route}",
		vars: { v: "version", route: "code" },
	},
	"releases.rule.residueHeld": {
		en: "release {v} shipped this unclosed work: record it there with {route}",
		vars: { v: "version", route: "code" },
	},
	"releases.rule.residueHeldEach": {
		en: "each issue's own release shipped its landing ({versions}); record each there with {route}",
		vars: { versions: "text", route: "code" },
	},
	"releases.rule.residueRefused": {
		en: "each release shipped its issue's landing and refused its close ({refused}); a record there is refused until that is settled, then {route} closes it",
		vars: { refused: "text", route: "code" },
	},
	"releases.rule.residueHeldPartly": {
		en: "record {versions} with {route}; {refused} wait on the refusal of their close first",
		vars: { versions: "text", refused: "text", route: "code" },
	},
	"releases.rule.headHeldRecorded": {
		en: "{v} holds this head; this no-code work rides the next landing's cut",
		vars: { v: "version" },
	},
	"releases.rule.headHeldLate": {
		en: "{v} predates this work: record no-code work as version: null via {route}",
		vars: { v: "version", route: "code" },
	},
	"releases.rule.landedPromoted": {
		en: "landed on {branch}; promotion !{number} merged: record the served release with {route}",
		vars: { branch: "name", number: "count", route: "code" },
	},
	"releases.rule.landedDelivered": {
		en: "landed on {branch}, its delivery: no production and no approval asked",
		vars: { branch: "name" },
	},
	"releases.rule.asked": {
		en: "{name} asked; a holder of releases.approve approves or returns it",
		vars: { name: "name" },
	},
	"releases.rule.approverUnnamed": {
		en: "nobody may approve this project's releases, so no approval can be asked",
	},
	"releases.rule.noneLeft": {
		en: "{rule}, and none is left",
		vars: { rule: "said" },
	},
	"releases.rule.returned": {
		en: "an admin returned it; the master answers before it asks again",
	},
	"releases.rule.returnedWhy": {
		en: "an admin returned it: {why}; the master answers before it asks again",
		vars: { why: "text" },
	},
	"releases.rule.inProgress": {
		en: "the release run is working on production",
	},
	"releases.rule.joinedSinceHold": {
		en: "{issues} joined after the hold ({why}), so the wait is back",
		vars: { issues: "text", why: "text" },
	},
	"releases.rule.jobCarriesRun": {
		en: "the cut dispatched the job; send no release run yourself",
	},
	"releases.rule.awaitsProdConfirm": {
		en: "its production deploy waits on a person's confirm, given with {route}; the run stays open until then",
		vars: { route: "code" },
	},
	"releases.effect.confirmAfterApproval": {
		en: "Its production deploy then waits on a project admin's confirm.",
	},
	"releases.rule.issueShipped": { en: "the issue has shipped" },
	"requirements.dedup.notChecked": {
		en: "dedup was not checked: the head revision's vector is {status}",
		vars: { status: "code" },
	},
	"requirements.dedup.notWritten": {
		en: "dedup was not checked: the head revision's vector is not written yet",
	},
	"requirements.history.text.noted": {
		en: "{text}{note}",
		vars: { text: "said", note: "said" },
	},
	"requirements.history.note.dedup": { en: " ({why})", vars: { why: "said" } },
	"requirements.history.note.unchecked": {
		en: "agreed with a criterion not checkable on the running product: {which}",
		vars: { which: "text" },
	},
	"requirements.history.note.flagged": {
		en: " ({flagged}){dedup}",
		vars: { flagged: "said", dedup: "said?" },
	},
	"requirements.history.note.ready": {
		en: " (ready){dedup}",
		vars: { dedup: "said?" },
	},
	"requirements.history.note.noResult": {
		en: " (no readiness result){dedup}",
		vars: { dedup: "said?" },
	},
	"requirements.history.note.notReady": {
		en: " (not ready: {failed}){dedup}",
		vars: { failed: "code", dedup: "said?" },
	},
	"requirements.history.who.forge": { en: "Forge" },
	"standing.empty": { en: "" },
	"standing.acts": { en: "{acts}", vars: { acts: "saidList" } },
	"standing.effect.designAt": {
		en: "the approved {title}",
		vars: { title: "name" },
	},
	"standing.effect.contractAt": {
		en: "{contract} {v}",
		vars: { contract: "name", v: "version" },
	},
	"requirements.rule.noRunner": {
		en: "no runner bound: a person acts, or binds a runner",
	},
	"requirements.rule.draftAuthor": {
		en: "an open draft revision waits on its author to propose it",
	},
	"requirements.rule.agentReturned": {
		en: "returned with a reason: the master running its agent revises it",
	},
	"requirements.rule.agentDraft": {
		en: "agent draft: the master running that agent proposes or drops it",
	},
	"requirements.rule.designsFirst": {
		en: "linked designs are approved first, then a signer agrees it",
	},
	"requirements.rule.unjudged": {
		en: "{codes} hold no passing verdict yet",
		vars: { codes: "key" },
	},
	"requirements.rule.unjudgedOne": {
		en: "{codes} holds no passing verdict yet",
		vars: { codes: "key" },
	},
	"requirements.rule.ancestryUnread": {
		en: "{codes} wait on the live build's ancestry read",
		vars: { codes: "key" },
	},
	"requirements.rule.ancestryUnreadOne": {
		en: "{codes} waits on the live build's ancestry read",
		vars: { codes: "key" },
	},
	"requirements.rule.failed": { en: "{codes} failed", vars: { codes: "key" } },
	"requirements.rule.untraced": {
		en: "no issue criterion traces to {codes}",
		vars: { codes: "key" },
	},
	"requirements.rule.notDelivered": {
		en: "every linked issue has shipped, but {parts}, so it is not delivered{undeclared}",
		vars: { parts: "saidList", undeclared: "said?" },
	},
	"requirements.rule.noJudge": {
		en: "; no policy names a judge, so the master judges",
	},
	"requirements.rule.noReleaseRecorded": {
		en: "no release is recorded yet, so no verdict counts",
	},
	"requirements.rule.designsFirstR": {
		en: "linked designs are approved first, then a signer agrees this revision",
	},
	"standing.who.dash": { en: "—" },
	"requirements.rule.feedbackWaits": {
		en: "feedback about it waits on a person to pick its route: {keys}",
		vars: { keys: "key" },
	},
	"requirements.rule.ended": {
		en: "the requirement is {status}",
		vars: { status: "code" },
	},
	"requirements.rule.deferred": {
		en: "deferred out of the current release; it waits on nobody",
	},
	"requirements.rule.proposed": {
		en: "a proposed revision waits on a sign-off",
	},
	"requirements.rule.questionAsked": {
		en: "a question asked of it waits on a person",
	},
	"requirements.rule.stewardAsked": {
		en: "the steward asked what to do with this stuck draft",
	},
	"requirements.rule.noRevision": {
		en: "no current revision: only a current revision is agreed",
	},
	"requirements.rule.unagreed": {
		en: "a current revision not yet agreed waits on a sign-off",
	},
	"requirements.rule.pinBehind": {
		en: "A newer design revision or contract version exists.",
	},
	"requirements.rule.check": {
		en: "delivered at r{r}; the BA checks now, latest {date} ({days} working days){overdue}",
		vars: { r: "count", date: "date", days: "count", overdue: "said?" },
	},
	"requirements.rule.overdue": { en: ", and it is overdue" },
	"requirements.who.ba": { en: "BA" },
	"requirements.rule.breakdownWaits": {
		en: "a proposed breakdown waits to be accepted or rejected",
	},
	"requirements.rule.replan": {
		en: "planned against an earlier revision than r{r}",
		vars: { r: "count" },
	},
	"requirements.rule.replanUnknown": {
		en: "planned against an earlier revision",
	},
	"requirements.rule.breakdownDue": {
		en: "agreed, no issue; break it down now, latest {date} ({days} working days)",
		vars: { date: "date", days: "count" },
	},
	"requirements.rule.noIssue": { en: "agreed with no linked issue" },
	"requirements.rule.shippedProven": {
		en: "no issue carries it and every criterion passes on the running build",
	},
	"requirements.rule.shippedNotProven": {
		en: "no issue carries it; it rests on shipped capability, but {parts}{undeclared}",
		vars: { parts: "saidList", undeclared: "said?" },
	},
	"requirements.rule.startDelivery": {
		en: "every issue closed and every criterion passes; an act moves it",
	},
	"requirements.rule.deliveryQuestionOpen": {
		en: "start refused while a question stands open; answer at POST /api/questions/:id/answer",
	},
	"requirements.rule.deliveryUnchecked": {
		en: "start refused until the steward's check ends; runs at GET /api/projects/:id/steward-runs?subject=REQ-n",
	},
	"requirements.rule.deliveryCheckFailed": {
		en: "last check ended {state} at {ended}: {why}; runs at GET /api/projects/:id/steward-runs?subject=REQ-n",
		vars: { state: "code", ended: "instant", why: "text" },
	},
	"requirements.rule.heldByDecision": {
		en: "{rule}; a decision holds it {until}: {why}",
		vars: { rule: "said", until: "text", why: "text" },
	},
	"requirements.rule.byRule": {
		en: "no person gate asks this move, so Forge makes it by rule",
	},
	"requirements.rule.markDelivered": {
		en: "every criterion passes on the running build; an act marks it",
	},
	"requirements.rule.onlyDrafts": {
		en: "its only live issues are drafts awaiting promotion",
	},
	"requirements.rule.moving": { en: "agreed and its issues are being worked" },
	"requirements.rule.carried": {
		en: "{keys} stuck; {key} waits because {rule}",
		vars: { keys: "key", key: "key", rule: "said" },
	},
	"requirements.rule.parked": {
		en: "{keys} parked; {key} waits because {rule}",
		vars: { keys: "key", key: "key", rule: "said" },
	},
	"requirements.rule.allLanded": {
		en: "all {n} issues landed; {reason}",
		vars: { n: "count", reason: "said" },
	},
	"requirements.rule.releasesOnItsOwn": {
		en: "the project releases a landed change on its own",
	},
	"requirements.rule.queued": {
		en: "no issue is being worked: {keys} wait for the master",
		vars: { keys: "key" },
	},
	"requirements.who.noOwner": { en: "No owner" },
	"requirements.act.assignOwner": { en: "assign one" },
	"requirements.rule.noOwner": { en: "no owner is set" },
	"requirements.rule.tracedStepChanged": {
		en: "a traced step was removed or renamed: the assistant drafts a revision",
	},
	"requirements.rule.revisionSuggested": {
		en: "a traced design step changed; a suggested revision waits on a person",
	},
	"forecast.who.whoeverReaches": {
		en: "Whoever can reach {device}",
		vars: { device: "name" },
	},
	"masters.who.whoeverReachesPane": { en: "Whoever can reach the master pane" },
	"masters.act.answerDialog": {
		en: 'Answer the dialog on {pane}: "{text}"',
		vars: { pane: "said", text: "text" },
	},
	"masters.act.theMasterPane": { en: "the master pane" },
	"forecast.act.turnBoxOn": { en: "turn the box back on" },
	"forecast.act.unretire": { en: "return the runner to service" },
	"forecast.act.startRunner": { en: "start the runner" },
	"forecast.act.runnerOnline": { en: "bring the runner back online" },
	"forecast.act.signIn": { en: "sign the box in again" },
	"forecast.act.waitUsage": { en: "wait for the usage limit to reset" },
	"forecast.act.quarantine": { en: "wait out the quarantine or clear it" },
	"forecast.act.provision": { en: "finish provisioning the checkout" },
	"forecast.act.updateRunner": { en: "update the runner" },
	"forecast.act.bringRunnerBack": { en: "bring a runner back" },
	"forecast.reason.noRunner": {
		en: "no runner is registered for this project",
	},
	"forecast.reason.heldDevice": {
		en: "{device} is {reason}{detail}",
		vars: { device: "name", reason: "code", detail: "said?" },
	},
	"forecast.reason.runnersHeld": {
		en: "no runner can take this project's work: {held}",
		vars: { held: "saidList" },
	},
	"forecast.reason.masterSilent": {
		en: "the project's master has been silent since {at}, so nothing is dispatched",
		vars: { at: "instant" },
	},
	"forecast.reason.masterSilentFromStart": {
		en: "the master has been silent since it started",
	},
	"forecast.act.restartMaster": { en: "restart the master" },
	"forecast.reason.masterDialog": {
		en: "the project's master is stopped on a dialog ({rule})",
		vars: { rule: "code" },
	},
	"forecast.act.waitOut": {
		en: "wait out the {reason}",
		vars: { reason: "code" },
	},
	"forecast.reason.passRefused": {
		en: "the master's last pass was refused ({reason}): {detail}",
		vars: { reason: "code", detail: "text" },
	},
	"forecast.act.releaseToMaster": { en: "release it to the master" },
	"forecast.reason.manualIntake": {
		en: "manual intake: an open issue waits for a person to release it",
	},
	"forecast.act.breakCycle": { en: "break the cycle" },
	"forecast.reason.cycle": {
		en: "{key} sits on a cycle of blocks edges",
		vars: { key: "key" },
	},
	"forecast.act.landFirst": { en: "land first" },
	"forecast.reason.notForecast": {
		en: "{item} waits on {key}, which is not open work this project forecasts",
		vars: { item: "key", key: "key" },
	},
	"forecast.reason.waitsOn": {
		en: "waits on {key}: {reason}",
		vars: { key: "key", reason: "said" },
	},
	"forecast.act.cutNextThenApprove": {
		en: "cut the next version, then approve it",
	},
	"forecast.act.cutNext": { en: "cut the next version" },
	"forecast.reason.approval": {
		en: "each release needs a releases.approve holder{holders}, so no date",
		vars: { holders: "said?" },
	},
	"forecast.reason.manual": {
		en: "production does not deploy on land: a project.admin holder cuts releases",
	},
	"forecast.reason.masterCuts": {
		en: "the project's master cuts releases, which is routine, so no date",
	},
	"forecast.reason.masterCutsPersonApproves": {
		en: "the master cuts it, then an approver{holders} approves it, so no date",
		vars: { holders: "said?" },
	},
	"forecast.reason.masterRecords": {
		en: "no production environment declared: the project's master records the landing",
	},
	"forecast.reason.noProduction": {
		en: "no production environment declared, so no release carries it",
	},
	"forecast.reason.allLanded": {
		en: "every included issue has landed; {reason}",
		vars: { reason: "said" },
	},
	"contracts.act.approveOrReturn": {
		en: "approve or return {v}",
		vars: { v: "version" },
	},
	"contracts.rule.proposed": {
		en: "providedTurn: a recorded version is proposed until its approver decides it (contract/approval.ts:approverRefusal)",
	},
	"contracts.who.orgAdmin": { en: "An org admin" },
	"contracts.who.consumers": { en: "{n} consumers", vars: { n: "count" } },
	"contracts.act.adoptBy": {
		en: "adopt {v} now; latest {date}",
		vars: { v: "version", date: "date" },
	},
	"contracts.rule.window": {
		en: "providedTurn: a consumer still builds on a pre-breaking version",
	},
	"contracts.act.noConsumer": { en: "No consumer" },
	"contracts.act.everyConsumerOn": {
		en: "every consumer is on {v}",
		vars: { v: "version" },
	},
	"contracts.act.behind": {
		en: "{n} of {total} {consumers} behind, no window open",
		vars: { n: "count", total: "count", consumers: "agreement" },
	},
	"contracts.rule.providedSteady": {
		en: "providedTurn: nothing is proposed or owed inside a window",
	},
	"contracts.act.adaptBy": {
		en: "adapt to {v} now; latest {date}",
		vars: { v: "version", date: "date" },
	},
	"contracts.rule.breaking": {
		en: "consumedTurn: the provider approved a breaking version; verify or decline it",
	},
	"contracts.who.projectMember": { en: "A project member" },
	"contracts.act.noVersion": { en: "the provider has published no version" },
	"contracts.act.onLatest": {
		en: "on the latest, {v}",
		vars: { v: "version" },
	},
	"contracts.act.builtAgainst": {
		en: "built against {ours}; {v} is current",
		vars: { ours: "version", v: "version" },
	},
	"contracts.act.builtAgainstNone": {
		en: "built against no version; {v} is current",
		vars: { v: "version" },
	},
	"contracts.rule.consumedSteady": {
		en: "consumedTurn: no breaking item is open",
	},
	"workflows.act.decideNode": { en: "decide keep, rewrite or delete" },
	"workflows.rule.code": { en: "{code}", vars: { code: "code" } },
	"workflows.act.reviseToWording": {
		en: "revise the design to the new wording",
	},
	"workflows.act.reviseToContract": { en: "revise the design to the contract" },
	"workflows.act.repairToDesign": {
		en: "repair the build to the approved design",
	},
	"workflows.act.observeAgain": { en: "observe the workflow again" },
	"workflows.act.proposeRevision": { en: "propose a design revision" },
	"workflows.act.repairBuild": { en: "repair the build" },
	"workflows.act.recoverRun": {
		en: "recover the {state} run",
		vars: { state: "code" },
	},
	"workflows.act.decideSuggestion": { en: "accept or reject the suggestion" },
	"workflows.act.keep": {
		en: "propose a revision adopting the code, or build the plan",
	},
	"workflows.act.rewrite": { en: "break the rewrite into issues" },
	"workflows.act.delete": { en: "break the deletion into issues" },
	"workflows.rule.decided": {
		en: "the node is decided {verdict}",
		vars: { verdict: "code" },
	},
	"workflows.rule.notInDesign": {
		en: "code outside the design waits: keep, rewrite or delete",
	},
	"workflows.rule.rewriteDue": {
		en: "rewrite due ({rule}); keeping it is the owner's recorded decision",
		vars: { rule: "code" },
	},
	"workflows.act.buildToPlan": { en: "build it to the plan" },
	"workflows.rule.upcoming": {
		en: "a planned node no code builds yet is built to the plan",
	},
	"workflows.act.decideInRound": {
		en: "decide keep or rewrite in the decision round",
	},
	"workflows.rule.belowThreshold": {
		en: "an undecided Wrong node below threshold waits on the orchestrator",
	},
	"designs.act.approveOrReturn": { en: "approve or return the design" },
	"designs.rule.youDecide": { en: "a proposed revision is yours to decide" },
	"designs.rule.approverDecides": {
		en: "a holder of workflow-designs.approve decides the design, person or agent",
	},
	"designs.rule.masterDecides": {
		en: "a revision is proposed; the project's master approves or returns it",
	},
	"designs.act.repin": { en: "re-pin basedOn" },
	"designs.act.approveBase": { en: "approve the designs it builds on" },
	"designs.title.repinBatch": {
		en: "{n} {designs} only {need} {its} pin moved",
		vars: {
			n: "count",
			designs: "agreement",
			need: "agreement",
			its: "agreement",
		},
	},
	"designs.act.repinBatch": {
		en: "approve {n} pin-only {changes}",
		vars: { n: "count", changes: "agreement" },
	},
	"designs.rule.repinBatch": {
		en: "their base was approved again; they differ only in their pins",
	},
	"designs.act.revise": { en: "revise it" },
	"designs.act.reviseR": { en: "revise the returned revision" },
	"designs.rule.returned": {
		en: "a returned design is owed by the project's master",
	},
	"designs.act.finish": { en: "finish and propose it" },
	"designs.rule.draft": {
		en: "a draft design is proposed once its master finishes drawing it",
	},
	"designs.rule.approved": {
		en: "the design is approved",
	},
	"designs.rule.notUnderApproval": {
		en: "this workflow is not under design approval",
	},
	"designs.rule.withdrawn": {
		en: "withdrawn before any revision was approved; nothing waits on it",
	},
	"modules.act.queued": { en: "{n} queued", vars: { n: "count" } },
	"modules.act.paused": { en: "{n} paused", vars: { n: "count" } },
	"modules.act.counts": { en: "{parts}", vars: { parts: "saidDots" } },
	"modules.act.nothingOpen": { en: "nothing open" },
	"modules.rule.quiet": {
		en: "Nothing pending",
	},
	"questions.rule.unheld": {
		en: "a question no issue, requirement or feedback holds: answer it on Approvals",
	},
	"designs.who.aPerson": { en: "A person" },
	"designs.act.settleMarkers": {
		en: "decide {n} {places} where the code and the design differ",
		vars: { n: "count", places: "agreement" },
	},
	"designs.rule.needsYou": {
		en: "a marker source waits on a person, or a node awaits decision",
	},
	"designs.rule.masterSettles": {
		en: "the master reconciles the code to the approved design",
	},
	"runs.step.masterGone": {
		en: "opened for a resident master with no live master session",
	},
	"runs.step.masterNamed": {
		en: "resident master `{name}`'s own run: no step; see residentMaster.lastHeartbeatAt",
		vars: { name: "name" },
	},
	"runs.step.masterSession": {
		en: "resident master session {id}'s own run: no step; see residentMaster.lastHeartbeatAt",
		vars: { id: "key" },
	},
	"runs.step.boxOver": {
		en: "a box drives this run over {keys} with no phase open",
		vars: { keys: "key" },
	},
	"runs.step.boxOverUnnamed": {
		en: "a box drives this run with no phase open",
	},
	"runs.step.jobNone": {
		en: "no pipeline step stamped on this run",
	},
	"runs.step.noLane": { en: "no step stamped, and the run is on neither lane" },
	"runs.final.unclassified": {
		en: "failed with no FAILURE_CAUSES cause recorded: unclassified",
	},
	"runs.final.failed": { en: "failed: {cause}", vars: { cause: "code" } },
	"runs.final.noStopRecord": {
		en: "no kernel_transitions row records who stopped it",
	},
	"runs.final.landedNote": {
		en: " (it landed at {at}, and no move to an outcome followed)",
		vars: { at: "instant" },
	},
	"runs.final.close": { en: "{close}", vars: { close: "code" } },
	"runs.final.unrecordedClose": { en: "an unrecorded close" },
	"runs.final.closedDone": {
		en: "session closed ({close}); every issue reached an outcome",
		vars: { close: "said" },
	},
	"runs.final.noCloseRecord": {
		en: "no kernel_transitions row records the close of this session",
	},
	"runs.final.unreadable": {
		en: "session closed ({close}); {keys} unread, no outcome",
		vars: { close: "said", keys: "key" },
	},
	"runs.final.unreadableNone": {
		en: "session closed ({close}); no issue reads back",
		vars: { close: "said" },
	},
	"runs.final.gaveBack": {
		en: "session closed {close}; work given back",
		vars: { close: "said" },
	},
	"runs.final.shortOf": {
		en: "session closed ({close}) with {missed}, short of an outcome",
		vars: { close: "said", missed: "saidSeries" },
	},
	"runs.final.missed": {
		en: "{key} at {status}{landed}",
		vars: { key: "key", status: "status", landed: "said?" },
	},
	"runs.final.runCancelled": { en: "the pipeline run is cancelled" },
	"runs.final.sessionEnded": {
		en: "its session ended {why}",
		vars: { why: "code" },
	},
	"runs.final.completed": { en: "the pipeline run completed" },
	"runs.final.noCompletionRecord": {
		en: "no kernel_transitions row records the completion of this run",
	},
	"runs.live.dispatchedRunning": {
		en: "jobs.status dispatched and its agent session running",
	},
	"runs.live.notAcked": {
		en: "jobs.status dispatched: a box took it and has not acked",
	},
	"runs.live.heldByMaster": {
		en: "jobs.held_by: a master prepared it and has not started it",
	},
	"runs.live.admitted": { en: "admitted, and no box or master has taken it" },
	"runs.live.starting": {
		en: "the run session is starting (runtimeState or ledger incarnation starting)",
	},
	"runs.live.sessionIs": {
		en: "the run session is {status}",
		vars: { status: "code" },
	},
	"runs.live.heldIssuesOver": {
		en: "held: {issues} over, its agent works on",
		vars: { issues: "key" },
	},
	"runs.live.openNothing": {
		en: "the run is open and nothing has been dispatched on it yet",
	},
	"runs.live.noSession": {
		en: "the run is {status} with {n} live job(s) and no session",
		vars: { status: "code", n: "count" },
	},
	"runs.stuck.boxLive": {
		en: "the box reports {incarnation}; core ended session {session}; run still {status}",
		vars: { incarnation: "code", session: "code", status: "code" },
	},
	"runs.stuck.rootEnded": {
		en: "status {status} while its root ended ({rule})",
		vars: { status: "code", rule: "said" },
	},
	"runs.stuck.boxExited": {
		en: "the box reports the process gone; core still runs the session",
	},
	"runs.stuck.abandoned": {
		en: "{holder}'s claim on {key} stopped beating; the run is live",
		vars: { key: "key", holder: "name" },
	},
	"runs.stuck.claimStopped": {
		en: "{holder}'s claim on {key} stopped at {at}; the run is live",
		vars: { key: "key", holder: "name", at: "instant" },
	},
	"runs.stuck.claimLapsed": {
		en: "{holder}'s claim on {key} lapsed at {at}; the run is live",
		vars: { key: "key", holder: "name", at: "instant" },
	},
	"runs.stuck.silent": {
		en: "no live job; last sign {column} at {at}, over {mins} min ago",
		vars: { column: "code", at: "instant", mins: "count" },
	},
	"runs.stuck.stranded": {
		en: "the idle sweep found {key} stranded at {status} ({reason})",
		vars: { key: "key", status: "status", reason: "code" },
	},
	"runs.stuck.lockOverdue": {
		en: "the {environment} deploy lock expired at {at}; unclaimed for {mins} min",
		vars: { environment: "name", at: "instant", mins: "count" },
	},
	"runs.stuck.refusalOverdue": {
		en: "{environment} was held by run {run} until {at}; untaken for {mins} min",
		vars: { environment: "name", at: "instant", run: "key", mins: "count" },
	},
	"runs.stuck.gateOverdue": {
		en: "the {gate} gate was due at {at}; no attempt in {mins} min",
		vars: { gate: "code", at: "instant", mins: "count" },
	},
	"runs.stuck.clearQueued": { en: "queued: nothing has taken it yet" },
	"runs.stuck.clearClaimed": { en: "claimed: its holder has not started it" },
	"runs.stuck.clearPerson": { en: "waiting on a person is never stuck" },
	"runs.stuck.clearGate": {
		en: "the gate has not passed its own deadline by the stuck threshold",
	},
	"runs.stuck.finished": { en: "a finished run is never stuck" },
	"runs.stuck.clearMoved": {
		en: "moved inside {mins} min; no lapse, no disagreement, no stranding",
		vars: { mins: "count" },
	},
	"runs.stuck.noReaper": {
		en: "no reaper times this run: the master or a person ends it",
	},
	"runs.stuck.after": {
		en: "stuck after {mins} min: {detail}",
		vars: { mins: "count", detail: "said" },
	},
	"runs.holder.foreignClaim": {
		en: "{holder}'s claim on {key} was taken in {tree}, not {worktree}",
		vars: { key: "key", holder: "name", tree: "name", worktree: "name" },
	},
	"runs.holder.claimIs": {
		en: "the claim on {key} is {verdict}: {detail}",
		vars: { key: "key", verdict: "code", detail: "text" },
	},
	"runs.holder.claimRule": {
		en: "issue_work_state.lease by {holder}: renewedAt + minutes",
		vars: { holder: "name" },
	},
	"runs.holder.claimRuleStopped": {
		en: "issue_work_state.lease by {holder}: renewedAt + minutes, stopped",
		vars: { holder: "name" },
	},
	"runs.holder.noDispatchedAt": {
		en: "dispatched with no dispatched_at: the ack reaper has no clock",
	},
	"runs.holder.reportedNoAck": {
		en: "dispatched with job events but no ack: no reaper times it",
	},
	"runs.holder.ackClock": {
		en: "unacked dispatch fails after {mins} min plus {grace} s grace; dispatched {at}",
		vars: { mins: "count", grace: "count", at: "instant" },
	},
	"runs.holder.sessionNotRunning": {
		en: "the job's session is {status}; only a running one is reaped",
		vars: { status: "code" },
	},
	"runs.holder.awaitingInput": {
		en: "the job's session awaits input: no silence clock runs",
	},
	"runs.holder.notReaped": {
		en: "the heartbeat reaper does not sweep this session kind",
	},
	"runs.holder.noBeat": {
		en: "the job's session has no beat, start or update time",
	},
	"runs.holder.heartbeatClock": {
		en: "fails a running session silent {mins} min (heartbeat_timeout); last beat {at}",
		vars: { mins: "count", at: "instant" },
	},
	"runs.holder.notPipeline": {
		en: "queued, but not a pipeline session: the queue hop skips it",
	},
	"runs.holder.turnClock": {
		en: "no turn reported for {mins} min fails it (turn_never_reported); beat {at}",
		vars: { mins: "count", at: "instant" },
	},
	"runs.holder.noQueueTime": {
		en: "the job's queued session carries no dispatch or create time",
	},
	"runs.holder.queueClock": {
		en: "unclaimed in queue {mins} min fails it (queue_timeout); queued {at}",
		vars: { mins: "count", at: "instant" },
	},
	"runs.holder.resultClock": {
		en: "silent {mins} min plus {grace} s grace fails it (stale); last {at}",
		vars: { mins: "count", grace: "count", at: "instant" },
	},
	"runs.holder.reviewClock": {
		en: "a person declared it for review; it ends at {at} (run_session_review_expired)",
		vars: { at: "instant" },
	},
	"runs.holder.boxSilentClock": {
		en: "silent {mins} min fails it (run_session_box_silent); last beat {at}",
		vars: { mins: "count", at: "instant" },
	},
	"runs.holder.masterClock": {
		en: "a master silent {mins} min loses its holds; last beat {at}",
		vars: { mins: "count", at: "instant" },
	},
	"runs.holder.noMasterRoot": { en: "no master owns this root run" },
	"runs.holder.passUnknown": {
		en: "no stored pass of this master spans the run's opening",
	},
	"runs.holder.finished": {
		en: "a finished run holds nothing: its lease went with its end",
	},
	"runs.holder.runSession": { en: "Run session" },
	"runs.holder.job": { en: "{type} job", vars: { type: "code" } },
	"runs.holder.queued": { en: "no holder yet: the run is queued" },
	"runs.holder.parked": { en: "parked: a person owes the next act" },
	"runs.holder.gate": {
		en: "no holder: the run waits on a gate with no box taken",
	},
	"runs.holder.nothing": { en: "No holder" },
	"runs.holder.lockRule": {
		en: "deploy_locks.expires_at on {environment}: the next deploy reclaims the environment after it",
		vars: { environment: "name" },
	},
	"runs.holder.noClock": {
		en: "no claim, lock or beat is readable: no clock ends it",
	},
	"runs.step.earlier": {
		en: "issue_work_state.step reads {step} since {since}, before this run started at {started}",
		vars: { step: "code", since: "instant", started: "instant" },
	},
	"runs.step.finished": {
		en: "{detail}; a finished run keeps no step",
		vars: { detail: "said" },
	},
	"runs.title.release": { en: "Release {v}", vars: { v: "version" } },
	"runs.title.releaseBatch": { en: "Release batch" },
	"runs.title.deploy": {
		en: "Deploy {subject} to {environment}",
		vars: { subject: "name", environment: "name" },
	},
	"runs.title.run": { en: "Run" },
	"runs.title.judge": { en: "Judge" },
	"runs.title.masterPass": { en: "Master pass" },
	"runs.title.triage": { en: "Triage" },
	"runs.title.releaseCheck": { en: "Release check" },
	"runs.title.steward": { en: "Steward check" },
	"runs.attempt.noIssue": {
		en: "this run carries no issue: no earlier attempt counted",
	},
	"runs.master.none": { en: "No master" },
	"runs.lent.line": { en: "Lent past its slots for critical or high work" },
	"runs.reportUnheld.line": {
		en: "Its report names verdicts the record lacks: {ids}",
		vars: { ids: "code" },
	},
	"runs.list.scopeRule": {
		en: "live: running or paused; finished: completed, failed or cancelled",
	},
	"runs.list.excludedChat": { en: "a chat's one-shot run is not an agent run" },
	"runs.list.excludedMaster": {
		en: "a resident master's own run is served by masters/standing",
	},
	"automation.state.off": { en: "paused: an off schedule is never claimed" },
	"automation.state.ownerGone": {
		en: "owner gone: refused SCHEDULE_OWNER_GONE until an admin saves it",
	},
	"automation.state.failing": {
		en: "its last {n} fires failed, at or above scheduleFailStreak {limit}",
		vars: { n: "count", limit: "count" },
	},
	"automation.state.firing": { en: "its newest fire is running" },
	"automation.state.underStreak": {
		en: "{n} failed in a row, under scheduleFailStreak {limit}",
		vars: { n: "count", limit: "count" },
	},
	"automation.state.on": { en: "enabled, and its newest fire did not fail" },
	"overview.hold.who.forge": { en: "Forge" },
	"overview.hold.who.blockerMachine": { en: "The machine it waits on" },
	"overview.hold.who.blockerPeer": { en: "The master or a peer run" },
	"overview.hold.who.blockerOther": { en: "Whoever the run named" },
	"overview.hold.act.resumesAt": { en: "resume it when the wait ends" },
	"overview.hold.act.resumesWhenClear": {
		en: "resume it once the gate clears",
	},
	"overview.hold.act.failsAt": { en: "fail it if nothing moves by then" },
	"overview.hold.act.nextPass": { en: "decide what follows on its next pass" },
	"overview.hold.act.reviveRunner": { en: "bring a runner online" },
	"overview.hold.act.updateRunner": { en: "update the runner" },
	"overview.hold.act.openCapableDevice": {
		en: "bring a matching device online",
	},
	"overview.hold.act.grantToken": { en: "let its token reach this project" },
	"overview.hold.act.settleContract": { en: "settle the contract" },
	"overview.hold.act.reviewPattern": { en: "review the new pattern" },
	"overview.hold.act.clearBlocker": {
		en: "clear the blocker so the run goes on",
	},
	"overview.hold.cause.failure.providerSpendCap": {
		en: "Hit the model provider's spend cap",
	},
	"overview.hold.cause.failure.providerUsageLimit": {
		en: "Hit the model provider's usage limit",
	},
	"overview.hold.cause.failure.providerSubscriptionDisabled": {
		en: "The model provider subscription is disabled",
	},
	"overview.hold.cause.failure.providerAuthExpired": {
		en: "The sign-in to the model provider expired",
	},
	"overview.hold.cause.failure.providerOverloaded": {
		en: "The model provider was overloaded",
	},
	"overview.hold.cause.failure.providerRefusedRequest": {
		en: "The model provider refused the request",
	},
	"overview.hold.cause.failure.agentStartupFailed": {
		en: "The agent failed to start",
	},
	"overview.hold.cause.failure.agentSkillMissing": {
		en: "The agent lacked a skill it needed",
	},
	"overview.hold.cause.failure.agentExitedWithoutResult": {
		en: "The agent exited without a result",
	},
	"overview.hold.cause.failure.agentKilled": { en: "The agent was killed" },
	"overview.hold.cause.failure.agentForgeDisconnected": {
		en: "The agent lost its Forge connection mid-session",
	},
	"overview.hold.cause.failure.agentStoppedOnQuestion": {
		en: "The agent stopped on a question",
	},
	"overview.hold.cause.failure.skillNotSynced": {
		en: "A skill was not synced to the runner",
	},
	"overview.hold.cause.failure.workspacePreflightFailed": {
		en: "The workspace failed its preflight check",
	},
	"overview.hold.cause.failure.workspaceDiskFull": {
		en: "The runner's disk was full",
	},
	"overview.hold.cause.failure.repoRootContention": {
		en: "Another run held the repository checkout",
	},
	"overview.hold.cause.failure.boxSessionSaturated": {
		en: "The runner had no free session",
	},
	"overview.hold.cause.failure.runnerUnreachable": {
		en: "The runner could not be reached",
	},
	"overview.hold.cause.failure.duplexChannelFailed": {
		en: "The link to the runner broke",
	},
	"overview.hold.cause.failure.sessionLost": { en: "The session was lost" },
	"overview.hold.cause.failure.heartbeatTimeout": {
		en: "The run stopped sending heartbeats",
	},
	"overview.hold.cause.failure.queueTimeout": {
		en: "It waited in the queue too long",
	},
	"overview.hold.cause.failure.turnNeverReported": {
		en: "A turn never reported back",
	},
	"overview.hold.cause.failure.noClientAck": {
		en: "The runner never acknowledged the job",
	},
	"overview.hold.cause.failure.checkoutUnbound": {
		en: "The runner has no checkout bound",
	},
	"overview.hold.cause.failure.credentialMintFailed": {
		en: "A credential could not be issued",
	},
	"overview.hold.cause.failure.credentialRefused": {
		en: "The runner's credential cannot reach this project",
	},
	"overview.hold.cause.failure.attachmentUnreadable": {
		en: "An attachment could not be read",
	},
	"overview.hold.cause.failure.boxCannotConfineChat": {
		en: "The runner cannot confine a chat session",
	},
	"overview.hold.cause.failure.dispatchFailed": {
		en: "It could not be dispatched",
	},
	"overview.hold.cause.failure.forgeBudgetExhausted": {
		en: "The Forge budget ran out",
	},
	"overview.hold.cause.failure.runnerUnsupportedType": {
		en: "The runner cannot run this kind of job",
	},
	"overview.hold.cause.failure.resumeFailed": { en: "It could not be resumed" },
	"overview.hold.cause.failure.residencyExpired": {
		en: "Its time on the runner ran out",
	},
	"overview.hold.cause.failure.parkUnanswered": {
		en: "A parked question went unanswered",
	},
	"overview.hold.cause.failure.auditRanBlind": {
		en: "The audit ran without its inputs",
	},
	"overview.hold.cause.failure.sessionAuthorityRefused": {
		en: "The session was refused its authority",
	},
	"overview.hold.cause.failure.orphanUnderTerminalRun": {
		en: "Its run had already ended",
	},
	"overview.hold.cause.failure.pipelineCancelled": {
		en: "The pipeline was cancelled",
	},
	"overview.hold.cause.failure.pipelineCompleted": {
		en: "The pipeline had already completed",
	},
	"overview.hold.cause.failure.pipelineFailed": { en: "The pipeline failed" },
	"overview.hold.cause.failure.migrationZombieCleanup": {
		en: "A cleanup closed it after a migration",
	},
	"overview.hold.cause.failure.manualOpsStaleChatSchedule": {
		en: "An operator closed a stale chat schedule",
	},
	"overview.hold.cause.failure.userCancelled": { en: "A person cancelled it" },
	"overview.hold.cause.failure.releaseNotShipped": {
		en: "The release closed with nothing recording it shipped",
	},
	"overview.hold.cause.failure.releaseCancelledWithoutAbort": {
		en: "The release was cancelled with no abort on record",
	},
	"overview.hold.cause.failure.unclassified": {
		en: "It failed for a reason Forge could not name",
	},
	"overview.hold.cause.gate.allDevicesExhausted": {
		en: "Every runner was busy; it retries by itself",
	},
	"overview.hold.cause.gate.verifyUnavailable": {
		en: "A verifier was not available",
	},
	"overview.hold.cause.gate.retryCooldown": {
		en: "Cooling down before its next retry",
	},
	"overview.hold.cause.gate.retryRoundsExhausted": {
		en: "Retried too many times; it will not resume itself",
	},
	"overview.hold.cause.gate.paneLostRepeatedly": {
		en: "Its box kept losing the job; a person resumes it",
	},
	"overview.hold.cause.gate.nonRetryableTerminal": {
		en: "Failed in a way a retry cannot fix",
	},
	"overview.hold.cause.gate.deployLocked": {
		en: "Another run holds the deploy lock",
	},
	"overview.hold.cause.gate.issueBusy": {
		en: "Another run is working this issue",
	},
	"overview.hold.cause.gate.contractWaitUnsettled": {
		en: "Waiting on a contract version to settle",
	},
	"overview.hold.cause.gate.patternReviewPending": {
		en: "A new pattern waits for review",
	},
	"overview.hold.cause.gate.scopeHeld": { en: "Another run holds its scope" },
	"overview.hold.cause.gate.slotFull": { en: "Its project uses every slot" },
	"overview.hold.cause.gate.runnerStale": {
		en: "The runners have not checked in recently",
	},
	"overview.hold.cause.gate.capabilityUnmet": {
		en: "Waiting for a device with the platform its work needs",
	},
	"overview.hold.cause.gate.runnerTooOld": {
		en: "The runner is too old for this job",
	},
	"overview.hold.cause.gate.blocked": {
		en: "The run reported that it is blocked",
	},
	"overview.hold.cause.gate.paused": { en: "The run is paused" },
	"overview.hold.cause.gate.other": { en: "Waiting behind a gate" },
	"overview.hold.cause.gate.person": { en: "Waiting on a person" },
	"overview.hold.cause.stuck.silent": { en: "The run went silent" },
	"overview.hold.cause.stuck.leaseExpired": { en: "Its lease ran out" },
	"overview.hold.cause.stuck.leaseAbandoned": {
		en: "Its holder left the lease behind",
	},
	"overview.hold.cause.stuck.disagreement": {
		en: "The runner and Forge disagree on its state",
	},
	"overview.hold.cause.stuck.stranded": {
		en: "It has nothing set to move it on",
	},
	"overview.hold.cause.stuck.overdue": { en: "It is past its due time" },
	"overview.hold.cause.stuck.other": { en: "It stopped moving" },
	"overview.signal.noSlotsNote": {
		en: "No master",
	},
	"overview.record.waiting": {
		en: "{n} {issues} waiting",
		vars: { n: "count", issues: "agreement" },
	},
	"overview.record.notOnLive": {
		en: "{title} · {why}",
		vars: { title: "text", why: "text" },
	},
	"workflows.reconcile.unobserved": {
		en: "the code has not been observed against this design",
	},
	"workflows.reconcile.undecided": {
		en: "{n} marked node(s) wait on a keep, rewrite or delete decision",
		vars: { n: "count" },
	},
	"workflows.reconcile.cleaning": {
		en: "{n} decided node(s) wait on their build issue to close",
		vars: { n: "count" },
	},
	"workflows.reconcile.unbuilt": {
		en: "{n} decided node(s) have no build issue or adopting revision",
		vars: { n: "count" },
	},
	"workflows.reconcile.nothingMarked": {
		en: "no node is marked or decided, so nothing waits on a reconciliation",
	},
	"workflows.reconcile.unreleased": {
		en: "{keys} is not in a released version yet",
		vars: { keys: "key" },
	},
	"workflows.reconcile.notReobserved": {
		en: "Observed before {v} carried the builds; not re-observed at deploy",
		vars: { v: "version" },
	},
	"workflows.reconcile.unproven": {
		en: "{n} traced criterion(s) are not proven by a passing verdict",
		vars: { n: "count" },
	},
	"workflows.reconcile.carried": {
		en: "every marked node is decided and {v} carried its builds",
		vars: { v: "version" },
	},
	"workflows.reconcile.kept": {
		en: "every decided node is kept by an approved, matching revision",
	},
	"masters.verdict.standingUnreadable": {
		en: "the box cannot read whether this project was stood down",
	},
	"masters.verdict.stoodDownAlive": {
		en: "stood down, but a pane is up; the box leaves it",
	},
	"masters.verdict.restarting": {
		en: "the box is handing over to a new build ({cause})",
		vars: { cause: "text" },
	},
	"masters.verdict.runnerNotAccepting": {
		en: "this box's runner is {status}: no new work, no master",
		vars: { status: "code" },
	},
	"masters.verdict.runnerExclusive": {
		en: "this box is reserved for platform work: no master",
	},
	"masters.verdict.stoodDown": { en: "its owner stood this master down" },
	"masters.verdict.noTerminal": {
		en: "the box has no terminal multiplexer for a master pane",
	},
	"masters.verdict.idleWindowWork": {
		en: "there was work inside the idle window",
	},
	"masters.verdict.childrenUnfinished": {
		en: "child runs whose close has not finished: {names}",
		vars: { names: "text" },
	},
	"masters.verdict.paneUnheard": {
		en: "pane silent",
	},
	"masters.verdict.paneDoing": {
		en: "its pane is {doing}",
		vars: { doing: "code" },
	},
	"masters.verdict.paneReported": {
		en: "its pane reported `{event}` {m}m ago",
		vars: { event: "code", m: "count" },
	},
	"masters.verdict.childClosed": {
		en: "a child run closed {m}m ago",
		vars: { m: "count" },
	},
	"masters.verdict.noChildDeclared": { en: "it declared no child run" },
	"masters.verdict.childrenClosed": {
		en: "all {n} child run(s) it declared are closed{last}",
		vars: { n: "count", last: "said?" },
	},
	"masters.verdict.lastClosedAgo": {
		en: ", the last {m}m ago",
		vars: { m: "count" },
	},
	"masters.verdict.retire": {
		en: "idle: last hook `{event}` {m}m ago, {declared}",
		vars: { event: "code", m: "count", declared: "said" },
	},
	"masters.verdict.archived": {
		en: "project archived at {at}; unarchive to drive it again",
		vars: { at: "instant" },
	},
	"masters.verdict.archivedWithheld": {
		en: "{archived}: no master is placed",
		vars: { archived: "said" },
	},
	"masters.verdict.archivedRetire": {
		en: "{archived}: its master is retired",
		vars: { archived: "said" },
	},
	"masters.verdict.archivedHeld": {
		en: "{archived}: pane idle, retired once {held} clears",
		vars: { archived: "said", held: "saidList" },
	},
	"masters.verdict.archivedJobPanes": {
		en: "{n} job pane(s) still running",
		vars: { n: "count" },
	},
	"masters.verdict.placementUnreadable": {
		en: "its placement record is unreadable here ({why})",
		vars: { why: "text" },
	},
	"masters.verdict.placementUnrecorded": {
		en: "no record of what it was placed with",
	},
	"masters.verdict.inputChanged": {
		en: "{name} (placed {placed}, now {now})",
		vars: { name: "code", placed: "code", now: "code" },
	},
	"masters.verdict.inputsChanged": {
		en: "what it runs on changed since it was placed: {changed}",
		vars: { changed: "saidList" },
	},
	"masters.verdict.heldNoWork": {
		en: "no admissible work: a successor would have nothing",
	},
	"masters.verdict.heldRuns": {
		en: "it holds {n} open run(s) whose subagent may still be working: {names}",
		vars: { n: "count", names: "text" },
	},
	"masters.verdict.heldTurnUnknown": {
		en: "neither hooks nor transcript say whether its turn is over",
	},
	"masters.verdict.inherited": {
		en: "{name} — {ended}",
		vars: { name: "name", ended: "text" },
	},
	"masters.verdict.placeFresh": {
		en: "work waits; starting a fresh session on the {model} model",
		vars: { model: "code" },
	},
	"masters.verdict.passEndedReplace": {
		en: "pass over, nothing running; fresh session next",
		vars: {},
	},
	"masters.verdict.replaceIdle": {
		en: "outdated ({why}); no run, no turn",
		vars: { why: "said" },
	},
	"masters.verdict.replaceInherits": {
		en: "outdated ({why}), idle; its successor inherits {runs}",
		vars: { why: "said", runs: "saidList" },
	},
	"masters.verdict.keptDrains": {
		en: "outdated ({why}); draining; replacement waits: {held}",
		vars: { why: "said", held: "saidList" },
	},
	"masters.verdict.keptCold": {
		en: "outdated ({why}); kept; replacement waits: {held}",
		vars: { why: "said", held: "saidList" },
	},
	"masters.verdict.liveChecksWait": {
		en: "{verdict}; {n} live verdict(s) wait on a pane",
		vars: { verdict: "said", n: "count" },
	},
	"masters.verdict.actsWait": {
		en: "{verdict}; {n} act(s) wait on the master: {acts}",
		vars: { verdict: "said", n: "count", acts: "text" },
	},
	"masters.verdict.keptNudge": {
		en: "{kept}; nudge: {nudge}",
		vars: { kept: "said", nudge: "said" },
	},
	"masters.verdict.deafNoWork": {
		en: "no admissible work: no replacement would be placed",
	},
	"masters.verdict.deafNoServers": {
		en: "the project's MCP servers are unreadable: no replacement placed",
	},
	"masters.verdict.deafElsewhere": {
		en: "its conversation may run in the background: a replacement would exit",
	},
	"masters.verdict.deafLeave": {
		en: "its pane cannot be heard and {left}",
		vars: { left: "said" },
	},
	"masters.verdict.deadOnArrival": {
		en: "{pane} placed {m} min ago and never heard from: dead on arrival",
		vars: { pane: "name", m: "count" },
	},
	"masters.verdict.deadOnArrivalAgain": {
		en: "{pane} dead on arrival twice, {m} min unheard; left for a person",
		vars: { pane: "name", m: "count" },
	},
	"masters.verdict.deafReplace": {
		en: "its pane holds a replaced session's capability: every declaration refused",
	},
	"masters.verdict.mcpLostReplace": {
		en: "its pane's forge server stays disconnected: ended and placed again once",
	},
	"masters.verdict.mcpLostAgain": {
		en: "its replacement pane's forge server is disconnected too: left for a person",
	},
	"masters.verdict.nudgeNothingOwed": { en: "nothing is owed a pass" },
	"masters.verdict.nudgeNever": {
		en: "it has not been nudged about this work",
	},
	"masters.verdict.nudgeLimitPassed": {
		en: "it sits behind its account limit and the refresh window has passed",
	},
	"masters.verdict.nudgeLimitQueued": {
		en: "it sits behind its account limit; one nudge is queued",
	},
	"masters.verdict.nudgeLimitInside": {
		en: "it sits behind its account limit and was asked inside the window",
	},
	"masters.verdict.nudgeChangedOpen": {
		en: "the work changed and its pass is still open",
	},
	"masters.verdict.nudgeOnlyGone": {
		en: "the work only shrank: nothing new to act on",
	},
	"masters.verdict.nudgeChanged": {
		en: "the work changed since its last nudge",
	},
	"masters.verdict.nudgeRetry": {
		en: "its last nudge read {since} and the refresh window has passed",
		vars: { since: "code" },
	},
	"masters.verdict.nudgeRead": {
		en: "its last nudge read {since}",
		vars: { since: "code" },
	},
	"masters.verdict.readByLastPass": {
		en: "nothing was added since its last finished pass read the owed work",
	},
	"masters.verdict.quietInterval": {
		en: "its last {n} passes took no action; next wake waits {m} minutes",
		vars: { n: "count", m: "count" },
	},
	"masters.verdict.nothingClaimable": {
		en: "it has nothing claimable and no pane of its own running",
	},
	"masters.verdict.owedComposing": {
		en: "its owed work is still composing, so no count shows work yet",
	},
	"masters.verdict.nudgeComposing": {
		en: "what it owes is still composing: the next sweep reads it",
	},
	"masters.verdict.conversationElsewhere": {
		en: "its pane exited: a background process still runs its conversation",
	},
	"masters.verdict.conversationUnaskable": {
		en: "its pane exited over a background session the box cannot check",
	},
	"masters.refusal.slotsUndeclared": {
		en: "send maxJobPanes, a whole number from 1 to {max}; core holds no default (runner {version})",
		vars: { max: "count", version: "said" },
	},
	"masters.refusal.versionUnknown": { en: "version unknown" },
	"masters.refusal.passName": {
		en: "the {verb} pass started {at}{on}",
		vars: { verb: "code", at: "instant", on: "said?" },
	},
	"masters.refusal.passOn": { en: " on {key}", vars: { key: "key" } },
	"masters.refusal.passAlreadyOpen": {
		en: "this master already has {pass} open, id {id}; it closes when ended ({settle})",
		vars: { pass: "said", id: "code", settle: "code" },
	},
	"masters.refusal.passOpenNow": {
		en: " Open now: {pass}.",
		vars: { pass: "said" },
	},
	"masters.refusal.noPassOpen": {
		en: " No pass is open; open one with {call} first.",
		vars: { call: "code" },
	},
	"masters.refusal.passEnded": {
		en: "{pass} ended {at}; a closed pass is final.{now}",
		vars: { pass: "said", at: "instant", now: "said" },
	},
	"masters.refusal.noSuchPass": {
		en: "this master has no pass {id}.{now}",
		vars: { id: "code", now: "said" },
	},
	"masters.refusal.projectArchived": {
		en: "this project was archived at {at}, so its master opens no pass: unarchive it (POST /api/projects/:id/unarchive) to drive it again",
		vars: { at: "instant" },
	},
	"masters.refusal.sessionEnded": {
		en: "this master session is {status}: register again (POST /api/devices/me/master-session) and open the pass there",
		vars: { status: "code" },
	},
	"masters.refusal.slotsNotDeclared": {
		en: "{device} declared no pane cap",
		vars: { device: "name" },
	},
	"runs.group.job": { en: "a job-lane run carries one issue, not a group" },
	"runs.group.master": {
		en: "a resident master's run carries no group of issues",
	},
	"runs.group.system": { en: "this run was not opened over a group of issues" },
	"runs.group.unrecoverable": {
		en: "the group this run opened over is not recoverable",
	},
	"onboarding.hint.designOne": { en: "{n} design", vars: { n: "count" } },
	"onboarding.hint.designMany": { en: "{n} designs", vars: { n: "count" } },
	"onboarding.hint.askForDesigns": { en: "Ask for designs" },
	"onboarding.hint.contextUnapproved": {
		en: "System context not approved yet.",
	},
	"onboarding.hint.contextDrafted": {
		en: "System-context design drafted.",
	},
	"onboarding.hint.noContext": { en: "System context missing." },
	"onboarding.hint.agentCan": {
		en: "The agent can draft the key designs from the code.",
	},
	"onboarding.hint.openQuestions": {
		en: "Open questions {n}{waiting}",
		vars: { n: "count", waiting: "said?" },
	},
	"onboarding.hint.waitingDays": {
		en: " · waiting {n} days",
		vars: { n: "count" },
	},
	"onboarding.hint.readAndDrafted": {
		en: "Drafted {designs} \u00b7 {tail}",
		vars: { designs: "said", tail: "said" },
	},
	"onboarding.hint.answerQuestions": { en: "Answer the questions" },
	"onboarding.hint.onboardingLead": { en: "Onboarding:" },
	"onboarding.hint.followUp": {
		en: "follow-up round waits on you · {tail}",
		vars: { tail: "said" },
	},
	"onboarding.hint.continue": { en: "Continue onboarding" },
	"onboarding.hint.waitsGate": {
		en: "Waits on the {gate} gate; the project works meanwhile.",
		vars: { gate: "code" },
	},
	"onboarding.hint.waitingOnMachine": {
		en: "Waiting on {who}{act}; the project works meanwhile.",
		vars: { who: "said", act: "said?" },
	},
	"onboarding.hint.colonAct": { en: ": {act}", vars: { act: "said" } },
	"onboarding.hint.waitsOn": {
		en: "Waits on {who}{act}; the project works meanwhile.",
		vars: { who: "said", act: "said?" },
	},
	"onboarding.hint.toAct": { en: " to {act}", vars: { act: "said" } },
	"onboarding.hint.jobQueued": {
		en: "The analysis job is queued for a runner; the project works meanwhile.",
	},
	"onboarding.hint.jobRunning": {
		en: "One analysis job is running; the project works meanwhile.",
	},
	"onboarding.hint.openOnboarding": { en: "Open onboarding" },
	"onboarding.hint.done": { en: "Onboarding done." },
	"onboarding.hint.waitApproval": {
		en: "{designs} wait on your approval.",
		vars: { designs: "said" },
	},
	"onboarding.hint.updating": { en: "Onboarding: updating designs." },
	"onboarding.hint.reading": { en: "Reading the code." },
	"onboarding.hint.failed": { en: "Onboarding analysis failed." },
	"onboarding.hint.failedWaits": {
		en: "Waits on: {who}",
		vars: { who: "said" },
	},
	"onboarding.hint.drewNothing": { en: "Drew nothing" },
	"onboarding.hint.retrying": {
		en: "Retrying: {line}",
		vars: { line: "said" },
	},
	"onboarding.hint.askReanalysis": { en: "Ask for a re-analysis" },
	"onboarding.hint.inProgress": { en: "Onboarding in progress." },
	"onboarding.hint.drafted": {
		en: "{designs} drafted.",
		vars: { designs: "said" },
	},
	"onboarding.hint.waitingAnalysis": { en: "Waiting for the analysis." },
	"workflows.marker.reworded": {
		en: "{key} reworded in r{since} after design r{approved} was approved",
		vars: { key: "key", since: "count", approved: "count" },
	},
	"workflows.marker.contractBreaking": {
		en: "{contract} v{v} is breaking; the baseline pins v{pinned}",
		vars: { contract: "name", v: "version", pinned: "version" },
	},
	"workflows.marker.builtBehind": {
		en: "built against r{built}, the step changed in r{changed}",
		vars: { built: "count", changed: "count" },
	},
	"workflows.marker.drift": {
		en: "code moved under this step at {sha}: {why}",
		vars: { sha: "code", why: "said" },
	},
	"workflows.marker.changesStep": {
		en: "r{r} changes this step",
		vars: { r: "count" },
	},
	"workflows.marker.changesLine": {
		en: "r{r} changes this line",
		vars: { r: "count" },
	},
	"workflows.marker.verdictFail": {
		en: "{key} criterion {n} failed{why}",
		vars: { key: "key", n: "count", why: "said?" },
	},
	"workflows.marker.colonWhy": { en: ": {why}", vars: { why: "said" } },
	"workflows.marker.reopened": {
		en: "{key} was reopened and is not closed again",
		vars: { key: "key" },
	},
	"workflows.marker.removesStep": {
		en: "r{r} removes this step",
		vars: { r: "count" },
	},
	"workflows.marker.rewires": {
		en: "r{r} rewires this line to {to}",
		vars: { r: "count", to: "name" },
	},
	"workflows.marker.removesLine": {
		en: "r{r} removes this line",
		vars: { r: "count" },
	},
	"workflows.marker.unbuilt": {
		en: "no code builds this yet (observed at {sha})",
		vars: { sha: "code" },
	},
	"workflows.marker.diverged": {
		en: "the code differs from the plan in {aspects}",
		vars: { aspects: "code" },
	},
	"workflows.marker.observedOnly": {
		en: "the code holds this, the design does not",
	},
	"requirements.history.kind.Revision": { en: "Revision" },
	"requirements.history.kind.Decision": { en: "Decision" },
	"requirements.history.kind.Withdrawn": { en: "Withdrawn" },
	"requirements.history.kind.Question": { en: "Question" },
	"requirements.history.kind.Answer": { en: "Answer" },
	"requirements.history.kind.Suggestion": { en: "Suggestion" },
	"requirements.history.kind.Agreed": { en: "Agreed" },
	"requirements.history.kind.Returned": { en: "Returned" },
	"requirements.history.kind.Status": { en: "Status" },
	"requirements.history.kind.Record": { en: "Record" },
	"requirements.history.kind.Picture": { en: "Picture" },
	"needsYou.title.designProposed": {
		en: "{title} · revision {revision} proposed",
		vars: { title: "said", revision: "count" },
	},
	"needsYou.title.question": { en: "A question a run asked" },
	"needsYou.act.decideProposal": {
		en: "approve or decline what an agent proposed",
	},
	"needsYou.rule.proposed": {
		en: "an agent proposed it, and only a person decides it",
	},
	"needsYou.title.release": {
		en: "Release {version}",
		vars: { version: "version" },
	},
	"integrations.health.both": {
		en: "{first} {second}",
		vars: { first: "said", second: "said" },
	},
	"integrations.health.unknownError": { en: "unknown error" },
	"integrations.health.connectedTo": {
		en: "Connected to {name}",
		vars: { name: "name" },
	},
	"integrations.health.timedOut": {
		en: "healthcheck timed out after {seconds}s",
		vars: { seconds: "count" },
	},
	"integrations.health.crashed": {
		en: "healthcheck crashed: {why}",
		vars: { why: "said" },
	},
	"integrations.health.github.noCredential": {
		en: "this connection holds no GitHub App credential",
	},
	"integrations.health.github.notInstalled": {
		en: "the App is not installed for this binding",
	},
	"integrations.health.github.noRepo": {
		en: "no owner/repo configured for this binding",
	},
	"integrations.health.github.installationGone": {
		en: "The App was removed from {account}; reinstall it through Connect GitHub",
		vars: { account: "name" },
	},
	"integrations.health.github.installationSuspended": {
		en: "{account} suspended the App's installation, so this binding reaches nothing",
		vars: { account: "name" },
	},
	"integrations.health.github.repositoryRemoved": {
		en: "{repository} was taken off the installation on {account}; add it back",
		vars: { repository: "text", account: "name" },
	},
	"integrations.health.github.installationUnrecorded": {
		en: "Installation {installation} is unrecorded; install the App through Connect GitHub",
		vars: { installation: "code" },
	},
	"integrations.health.github.notPermitted": {
		en: "App not permitted on {repository} (HTTP 403): grant it on the installation",
		vars: { repository: "text" },
	},
	"integrations.health.github.notAmong": {
		en: "{repository} is not among the repositories this App was installed on",
		vars: { repository: "text" },
	},
	"integrations.health.github.http": {
		en: "GitHub returned HTTP {status}",
		vars: { status: "code" },
	},
	"integrations.health.github.noWebhook": {
		en: "{repository} answers, but this App has no webhook address",
		vars: { repository: "text" },
	},
	"integrations.health.github.webhookOff": {
		en: "{repository} answers, but the App's webhook at {url} is off on GitHub",
		vars: { repository: "text", url: "text" },
	},
	"integrations.health.gitlab.noToken": {
		en: "this connection holds no GitLab access token",
	},
	"integrations.health.gitlab.unrecognised": {
		en: "GitLab does not recognise this token (HTTP 401 on {path})",
		vars: { path: "text" },
	},
	"integrations.health.gitlab.needsScope": {
		en: "GitLab refuses {path} (HTTP 403): needs {scope} scope and Developer role",
		vars: { path: "text", scope: "code" },
	},
	"integrations.health.gitlab.notVisible": {
		en: "this token cannot see {project} on {base} (HTTP 404)",
		vars: { project: "text", base: "text" },
	},
	"integrations.health.gitlab.http": {
		en: "GitLab returned HTTP {status} for {path}",
		vars: { status: "code", path: "text" },
	},
	"integrations.health.gitlab.noProject": {
		en: "token valid as {user}; no GitLab project named",
		vars: { user: "said" },
	},
	"integrations.health.gitlab.unnamedUser": { en: "an unnamed user" },
	"integrations.health.gitlab.hooksUnread": {
		en: "GitLab answered HTTP {status} listing webhooks: needs the Maintainer role",
		vars: { status: "code" },
	},
	"integrations.health.gitlab.noHook": {
		en: "GitLab has no webhook calling {url}",
		vars: { url: "said" },
	},
	"integrations.health.gitlab.hookPath": {
		en: "this core's /api/webhooks/in/<project slug>",
	},
	"integrations.health.gitlab.hookMissing": {
		en: "the GitLab webhook at {url} does not send {events}",
		vars: { url: "text", events: "text" },
	},
	"integrations.health.autoflow.noToken": {
		en: "no Autoflow access token configured",
	},
	"integrations.health.autoflow.signIn": {
		en: "store a token minted at {base} via an MCP client of {mcp}",
		vars: { base: "text", mcp: "text" },
	},
	"integrations.health.autoflow.signInShop": {
		en: 'store a token for site "{shop}" minted at {base} via {mcp}',
		vars: { base: "text", mcp: "text", shop: "name" },
	},
	"integrations.health.autoflow.expired": {
		en: "Autoflow token expired, no refresh ({reason})",
		vars: { reason: "code" },
	},
	"integrations.health.autoflow.refused": {
		en: "Autoflow refused the token ({why})",
		vars: { why: "said" },
	},
	"integrations.health.autoflow.http": {
		en: "Autoflow API error (HTTP {status}) at {url}",
		vars: { status: "code", url: "text" },
	},
	"integrations.health.autoflow.gqlError": {
		en: "Autoflow answered apiKeyContext with an error: {why}",
		vars: { why: "said" },
	},
	"integrations.health.autoflow.sites": {
		en: "token resolves to {n} sites; it serves one",
		vars: { n: "count" },
	},
	"integrations.health.autoflow.otherSite": {
		en: 'token is for "{site}", binding names "{shop}"',
		vars: { site: "said", shop: "name" },
	},
	"integrations.health.autoflow.noSlug": { en: "(no slug)" },
	"integrations.health.autoflow.valid": {
		en: "Autoflow access token is valid",
	},
	"integrations.health.autoflow.refreshRefused": {
		en: "Autoflow refresh refused ({reason}); nothing retries it: sign in again at {base} via an MCP client and store new tokens",
		vars: { reason: "code", base: "text" },
	},
	"integrations.health.sentry.noHost": { en: "no Sentry host configured" },
	"integrations.health.sentry.noToken": {
		en: "no Sentry auth token configured",
	},
	"integrations.health.sentry.authenticated": {
		en: "Authenticated — {n} organization(s) accessible",
		vars: { n: "count" },
	},
	"integrations.health.sentry.valid": { en: "Sentry auth token is valid" },
	"integrations.health.epodsystem.noKey": {
		en: "no Epodsystem API key configured",
	},
	"integrations.health.epodsystem.invalidKey": {
		en: "invalid Epodsystem API key",
	},
	"integrations.health.epodsystem.http": {
		en: "Epodsystem API error (HTTP {status})",
		vars: { status: "code" },
	},
	"integrations.health.epodsystem.valid": { en: "Epodsystem API key is valid" },
	"integrations.health.rocketchat.noServer": {
		en: "no Rocket.Chat serverUrl configured",
	},
	"integrations.health.rocketchat.noBot": {
		en: "no Rocket.Chat bot credentials configured",
	},
	"integrations.health.rocketchat.rejected": {
		en: "Rocket.Chat rejected the bot credential (HTTP {status})",
		vars: { status: "code" },
	},
	"integrations.health.rocketchat.http": {
		en: "Rocket.Chat /api/v1/me returned HTTP {status}",
		vars: { status: "code" },
	},
	"integrations.health.rocketchat.notOk": {
		en: "Rocket.Chat /api/v1/me not ok",
	},
	"integrations.health.coolify.forbidden": {
		en: "Coolify refused {route}: token lacks {missing}",
		vars: { route: "said", missing: "said" },
	},
	"integrations.health.coolify.theRoute": { en: "the requested route" },
	"integrations.health.coolify.ability": {
		en: "the {ability} ability ({token})",
		vars: { ability: "code", token: "code" },
	},
	"integrations.health.coolify.theAbility": {
		en: "the ability that route requires",
	},
	"integrations.health.coolify.noTargets": {
		en: "no deploy targets configured",
	},
	"integrations.health.coolify.reached": {
		en: "Reached {name}",
		vars: { name: "text" },
	},
	"integrations.health.coolify.reachedMany": {
		en: "Reached {n} resources: {names}",
		vars: { n: "count", names: "text" },
	},
	"designs.rule.baseUnapprovedAt": {
		en: "a design it builds on is not approved at its pin",
	},
	"designs.rule.baseAwaitsApproval": {
		en: "the designs it builds on are approved first",
	},
	"pulse.gap.noRelease": {
		en: "{n} closed issues: no release shipped through Forge places them on {live}",
		vars: { n: "count", live: "name" },
	},
	"pulse.gap.unrecordedOne": {
		en: "1 closed issue no release names",
		vars: {},
	},
	"pulse.gap.unrecordedMany": {
		en: "{n} closed issues no release names",
		vars: { n: "count" },
	},
	"designs.reason.repinOnly": {
		en: 'Re-pin of "{actWords}" on {flow}: {pins}',
		vars: {
			actWords: "said",
			flow: "name",
			pins: "text",
		},
	},
	"designs.reason.pinOnlyKernel": {
		en: "Forge approved it: only pins ({pins}) differ; fingerprint {fp} matches r{r}.",
		vars: { r: "count", pins: "text", fp: "code" },
	},
	"standing.act.takeOn": { en: "take on {key}", vars: { key: "key" } },
	"standing.act.moveOn": { en: "move {key} on", vars: { key: "key" } },
	"feedback.rule.carrierParked": {
		en: "{key} carries it and is parked; the master moves it on",
		vars: { key: "key" },
	},
	"standing.act.moveOnAnswered": {
		en: "move {key} on once answered",
		vars: { key: "key" },
	},
	"feedback.rule.carrierAsked": {
		en: "{key} carries it and waits on an answer asked in Needs you",
		vars: { key: "key" },
	},
	"feedback.rule.carrierWaits": {
		en: "{key} carries it and waits because {rule}",
		vars: { key: "key", rule: "said" },
	},
	"feedback.rule.releaseCarries": {
		en: "release {v} carries {issue}; {rule}",
		vars: { v: "version", issue: "said", rule: "said" },
	},
	"feedback.rule.carrierUnread": {
		en: "{key} carries it, and its own standing could not be read",
		vars: { key: "key" },
	},
	"feedback.rule.draftCarrier": {
		en: "routed to {key}, a draft nothing takes on by itself",
		vars: { key: "key" },
	},
	"standing.stuck.noOwner": { en: "No owner." },
	"standing.stuck.noMaster": {
		en: "It waits on the master, and no master serves this project.",
	},
	"standing.stuck.masterSilent": {
		en: "It waits on the master, and the project's master has gone silent.",
	},
	"standing.stuck.nobodyActs": {
		en: "{rule}.",
		vars: { rule: "said" },
	},
	"standing.stuck.draftCarrier": {
		en: "{key} is a draft, and nothing takes a draft on by itself.",
		vars: { key: "key" },
	},
	"standing.stuck.blocked": {
		en: "It waits on {who}: {rule}.",
		vars: { who: "said", rule: "said" },
	},
	"standing.stuck.overdue": {
		en: "{who} owes it since {date}.",
		vars: { who: "said", date: "date" },
	},
	"standing.stuck.answerOverdue": {
		en: "{what} was due by {date}.",
		vars: { what: "said", date: "date" },
	},
	"standing.config.noProductionEnvironment": {
		en: "Deploy binding held, but no environment has the production tier.",
	},
	"standing.stuck.via": {
		en: "{key}: {reason}",
		vars: { key: "key", reason: "said" },
	},
} as const satisfies Record<string, SaidEntry>;
